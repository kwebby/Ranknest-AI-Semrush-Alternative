"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Check, ImageOff, ImagePlus, LayoutTemplate, LoaderCircle, Plus, RefreshCw, Search, SlidersHorizontal, Wand2, X } from "lucide-react";
import { Blank, FOCUS, Notice, Panel, Picture, StepBar, Steps, Tick, ToolLinks, ownPicture, plural, shortDate } from "@/components/carousels/parts";
import { SecondCharge, useWaitingImages } from "@/components/carousels/PaidImages";
import type { KeptFailure } from "@/components/carousels/painting";
import { refusalText } from "@/components/carousels/refusal";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useOpened } from "@/components/carousels/useOpened";
import { useNarrow } from "@/components/dashboard/useNarrow";
import { useProperty } from "@/components/providers/PropertyProvider";
import type { WaitingImage } from "@/lib/ai/paid-images";
import { Pager } from "@/components/ui/Pager";
import { Frame } from "@/components/v2/Frame";
import { PageTools, usePageTitle } from "@/components/v2/PageTools";
import { Segmented } from "@/components/v2/Segmented";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import {
  ACCESSORIES,
  ASPECT_RATIOS,
  CLOTHING,
  MATCH_ELEMENTS,
  EXPRESSIONS,
  MAX_PERSONS,
  MAX_VARIATIONS,
  STYLE_PRESETS,
  emptySpec,
  newPerson,
  type PersonSpec,
  type ThumbProject,
  type ThumbSpec,
  type ThumbVariant,
  type ThumbTemplate,
} from "@/lib/thumbs/types";
import { VARIANT_HINTS, buildThumbPrompt, trimTitle } from "@/lib/thumbs/prompt";
import { BrandColors, Field, PersonCard, PositionPicker } from "./Controls";
import { ErrorPanel, type GenerationError } from "./ErrorPanel";
import { LayoutPlan } from "./LayoutPlan";
import { THUMB_LINKS } from "./links";
import { ModelPicker, type PickerModel } from "./ModelPicker";
import { ChipMultiSelect, OptionSelect } from "./OptionSelect";
import { TextDesigner } from "./TextDesigner";
import { GeneratingRow, NO_REFINE, VariantRow, type Refine } from "./VariantRow";
import { Lightbox } from "./VariantTools";
import { Compare, ContactSheet, SmallSizes, VARIANT_VIEWS, VariantDetails, type VariantView } from "./VariantViews";

/**
 * Thumb AI's three steps: Template, Details, Preview. It's a page and not a dialog, because a stray
 * click could close a dialog in the middle of a long form or a slow, paid run.
 *
 * The draft is saved as you type, from the moment you choose a template, so leaving loses nothing. Once
 * it's saved, the page takes the draft's own address, and its tab brings you back to it (useOpened).
 *
 * Only Generate, "1 more", "N more" and Regenerate paint. Opening a page, changing a step or a view,
 * and picking a template or a variation never do.
 *
 * Every press that pays asks the price first, for exactly that job (lib/thumbs/price), unless its images
 * are already being made: then it says so and asks for nothing.
 *
 * Images are saved as they're made, here or by AI chat, and an open page shows each one (`check`). When
 * one is paid for but couldn't be saved, saving it here is free. After a request that may have been charged
 * for, the next one that would pay asks first, and a yes sends exactly that request again (lib/thumbs/paint).
 */

const PAGES = ["Template", "Details", "Preview"] as const;
const NEW = "/ai/thumbnails/new";
/** How often an open page looks for images that are being made somewhere else. Tests replace the wait. */
const CHECK_MS = 3_000;
export const clock = { wait: (ms: number): Promise<void> => new Promise((go) => setTimeout(go, ms)) };
/** Fifteen minutes: six images, each as slow as they get. After that, it stops looking. */
const MAX_CHECKS = 300;

/** What Thumb AI's routes answer. */
interface Answer {
  project?: ThumbProject;
  projectId?: string;
  partial?: string[];
  problem?: { message: string };
  joined?: boolean;
  error?: string;
  message?: string;
  detail?: string;
  errors?: string[];
  provider?: string;
  model?: string;
  note?: string;
  token?: string;
}

/** The middle option, so switching models does not silently jump to the priciest setting. */
function middleOf(options: string[]): string {
  if (!options.length) return "";
  return options[Math.floor((options.length - 1) / 2)];
}
const TEMPLATES_PER_PAGE = 20;

export function ThumbBuilder({ projectId }: { projectId?: string }) {
  const opened = useOpened({ initialId: projectId, base: "/ai/thumbnails", fresh: NEW, others: ["history"] });
  return <Builder key={opened.session} id={opened.id} adopt={opened.adopt} />;
}

/** `id` is null for a new one, and changes once, when it gets its address (`adopt`). */
export function Builder({ id, adopt }: { id: string | null; adopt: (id: string) => void }) {
  // The one this page was opened for. A new one is already on screen when it gets its id.
  const [projectId] = useState(id);
  const router = useRouter();
  const { selected } = useProperty();
  const property = selected?.siteUrl ?? null;

  const [page, setPage] = useState(0);
  const [spec, setSpec] = useState<ThumbSpec>(emptySpec);
  const [project, setProject] = useState<ThumbProject | null>(null);
  const [templates, setTemplates] = useState<ThumbTemplate[]>([]);
  const [loadingTemplates, setLoadingTemplates] = useState(true);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [genError, setGenError] = useState<GenerationError | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [customising, setCustomising] = useState<string | null>(null);
  const [chosenModel, setChosenModel] = useState<PickerModel | null>(null);
  const [zoomed, setZoomed] = useState<ThumbVariant | null>(null);
  const [missing, setMissing] = useState(false);
  /** How many images are being painted now, beside the ones there already. */
  const [waiting, setWaiting] = useState(0);
  /** Its images are being made by another window, by AI chat, or by this page before it was opened again. */
  const [elsewhere, setElsewhere] = useState(false);
  /** Paid images that aren't saved, and requests that may have been charged for. */
  const [unsettled, setUnsettled] = useState<readonly WaitingImage[]>([]);
  /** What has to be answered before paying again, and what a yes sends. */
  const [question, setQuestion] = useState<{ certain: boolean; message: string; yes: () => void } | null>(null);
  /** The price question, and what a yes starts. */
  const [priceAsk, setPriceAsk] = useState<{ title: string; detail: string; confirm: string; yes: () => void } | null>(null);
  /** The price is being worked out. */
  const [pricing, setPricing] = useState(false);

  // how it's shown
  const [form, setForm] = useState<"form" | "plan">("form");
  const [view, setView] = useState<VariantView>("rows");
  const [picked, setPicked] = useState<string | null>(null);
  const [pair, setPair] = useState<[string, string]>(["", ""]);
  const [refines, setRefines] = useState<Record<string, Refine>>({});
  const narrow = useNarrow();
  const scroller = useRef<HTMLDivElement>(null);

  // template browsing
  const [query, setQuery] = useState("");
  const [tPage, setTPage] = useState(0);

  
  /* ── load templates, and an existing project when we have an id ── */
  useEffect(() => {
    void (async () => {
      try {
        const json = await fetch("/api/thumbs/templates", { cache: "no-store" }).then((r) => r.json());
        setTemplates(json?.templates ?? []);
      } catch {
        setNote("Couldn't load your template library.");
      } finally {
        setLoadingTemplates(false);
      }
    })();
  }, []);

  // Arriving from a library card: preselect that template and open on Details. Read from
  // location rather than useSearchParams so the page needs no Suspense boundary.
  useEffect(() => {
    if (projectId) return;
    const id = new URLSearchParams(window.location.search).get("template");
    if (!id) return;
    setSpec((s) => ({ ...s, templateId: id }));
    setPage(1);
    // Used once. Left in the address, it would start another draft each time this page's tab is opened.
    window.history.replaceState(null, "", NEW);
  }, [projectId]);

  useEffect(() => {
    if (!projectId) return;
    void (async () => {
      try {
        const json = await fetch(`/api/thumbs/projects/${projectId}`, { cache: "no-store" }).then((r) => r.json());
        if (json?.project) {
          wasMaking.current = json.project.status === "generating";
          setProject(json.project);
          setSpec(json.project.spec);
          setPage(json.project.variants?.length ? 2 : 1);
        } else {
          setMissing(true);
        }
      } catch {
        setMissing(true);
      }
    })();
  }, [projectId]);

  /** Asks if its images are being made, and what's waiting. It's free. False when they aren't, or nobody can say. */
  const check = useCallback(async (id: string): Promise<boolean> => {
    const json = (await fetch(`/api/thumbs/generate?id=${encodeURIComponent(id)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)) as { making?: boolean; waiting?: WaitingImage[] | null } | null;
    // When it can't say what's waiting, that doesn't mean nothing is.
    if (Array.isArray(json?.waiting)) setUnsettled(json.waiting);
    return json?.making === true;
  }, []);

  /** The variations as they're saved now. The form stays as it is. */
  const readVariants = useCallback(async (id: string) => {
    const json = (await fetch(`/api/thumbs/projects/${id}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)) as { project?: ThumbProject } | null;
    const saved = json?.project;
    if (saved) setProject((current) => (current?.id === saved.id ? { ...current, status: saved.status, variants: saved.variants } : current));
  }, []);

  const following = useRef(false);
  const closed = useRef(false);
  /** Shows each image as it's saved, while a run that this page isn't waiting for goes on. `reread` looks once even if it's over. */
  const follow = useCallback(
    async (id: string, reread = false) => {
      if (following.current) return;
      following.current = true;
      try {
        for (let i = 0; i < MAX_CHECKS && !closed.current; i += 1) {
          const making = await check(id);
          // One more look once it's done, for the last image.
          if (making || reread || i > 0) await readVariants(id);
          setElsewhere(making);
          if (!making) return;
          await clock.wait(CHECK_MS);
        }
        setElsewhere(false);
      } finally {
        following.current = false;
      }
    },
    [check, readVariants],
  );

  // When it opens, its images may already be being made, or have been finished since it was read.
  const opened = projectId !== null && project?.id === projectId;
  const wasMaking = useRef(false);
  useEffect(() => {
    closed.current = false;
    if (opened && projectId) void follow(projectId, wasMaking.current);
    return () => {
      closed.current = true;
    };
  }, [opened, projectId, follow]);

  // Its own address, from its first save on.
  useEffect(() => {
    if (project?.id && !projectId) adopt(project.id);
  }, [project?.id, projectId, adopt]);
  usePageTitle(project ? spec.title.trim() || "Untitled thumbnail" : null);

  const template = useMemo(
    () => templates.find((t) => t.id === spec.templateId) ?? null,
    [templates, spec.templateId],
  );

  /* ── persistence ──
   *
   * Autosaved on EVERY spec change, debounced, and always from a ref.
   *
   * Saving only on page change, with `spec` read from the enclosing closure, would persist the
   * value from BEFORE the click when a template is selected (`setSpec` then navigate in the same
   * tick), and reloading the project would restore the old template. React state is not readable synchronously after
   * setState, so the writer has to read a ref, never the render's copy.
   */
  const specRef = useRef(spec);
  specRef.current = spec;
  const projectIdRef = useRef<string | null>(projectId ?? null);
  projectIdRef.current = project?.id ?? null;

  // Serialises writes. Without it, two quick edits with no project id yet would both see a
  // null id and insert two rows for one session.
  const writing = useRef<Promise<void>>(Promise.resolve());

  const flush = useCallback(async () => {
    writing.current = writing.current.then(async () => {
      const body = { id: projectIdRef.current, spec: specRef.current };
      try {
        const json = await fetch("/api/thumbs/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }).then((r) => r.json());
        if (json?.project) {
          projectIdRef.current = json.project.id;
          // Keep the variants we already have: the save response carries them, but a
          // concurrent generation may have added more since this write was queued.
          setProject((current) =>
            current && current.variants.length > (json.project.variants?.length ?? 0)
              ? { ...json.project, variants: current.variants }
              : json.project,
          );
        }
      } catch {
        setNote("Couldn't save your draft — your work is still on screen.");
      }
    });
    return writing.current;
  }, []);

  // Debounced: a headline is typed a character at a time and each keystroke is a change.
  useEffect(() => {
    if (!spec.templateId) return; // nothing worth a row until a template is chosen
    const t = setTimeout(() => void flush(), 700);
    return () => clearTimeout(t);
  }, [spec, flush]);

  const goto = (next: number) => {
    setPage(next);
    scroller.current?.scrollTo({ top: 0 });
    // Write immediately as well, so leaving the tab mid-debounce still persists.
    if (specRef.current.templateId) void flush();
  };

  /* ── uploads ── */
  const uploadFor = async (files: FileList | null, key: string, apply: (urls: string[]) => void) => {
    if (!files?.length) return;
    setUploading(key);
    const form = new FormData();
    form.append("purpose", "asset"); // never a library template
    for (const f of Array.from(files)) form.append("file", f);
    try {
      const json = await fetch("/api/thumbs/upload", { method: "POST", body: form }).then((r) => r.json());
      const urls: string[] = (json?.assets ?? []).map((a: { url: string }) => a.url);
      if (!urls.length) setNote("That file couldn't be read as an image.");
      else apply(urls);
    } catch {
      setNote("Upload failed.");
    } finally {
      setUploading(null);
    }
  };

  const patchPerson = (id: string, patch: Partial<PersonSpec>) =>
    setSpec((s) => ({ ...s, persons: s.persons.map((p) => (p.id === id ? { ...p, ...patch } : p)) }));

  /* ── generation ── */
  /** Add to the set using whatever is selected NOW — including a model changed since. */
  const generateMore = (count: number) => generate(count);

  /**
   * Shows why a request made nothing, or only some of what was asked for. `again` sends exactly that
   * request again, with a yes to a possible second charge.
   */
  const explain = async (status: number, json: Answer, about: Partial<GenerationError>, again: (token: string) => void) => {
    const says = refusalText(json);
    const asks = json.error === "maybe_charged" || json.error === "image_lost";
    if (status === 409 && asks && json.token) {
      const { token } = json;
      setQuestion({ certain: json.error === "image_lost", message: says ?? "", yes: () => again(token) });
    } else if (status === 409) {
      // Nothing was started, so nothing failed.
      const other = json.error === "already_generating" && json.projectId && json.projectId !== projectIdRef.current ? `/ai/thumbnails/${json.projectId}` : undefined;
      setGenError({ title: "Nothing was started", note: says ?? json.detail, href: other });
    } else {
      setGenError({
        detail: json.detail,
        errors: json.errors,
        provider: json.provider ?? spec.provider,
        model: json.model ?? spec.modelId,
        ...about,
        // Its own sentence says whether it was charged for, and that comes first.
        note: says ?? json.note ?? about.note,
      });
    }
    const mine = projectIdRef.current;
    if (!mine && json.projectId && json.error !== "already_generating") {
      // The server saved this thumbnail before anything went wrong. Go on with that one: another new one
      // wouldn't know that it may already have been paid for.
      const saved = (await fetch(`/api/thumbs/projects/${json.projectId}`, { cache: "no-store" })
        .then((r) => r.json())
        .catch(() => null)) as { project?: ThumbProject } | null;
      if (saved?.project) setProject(saved.project);
      await check(json.projectId);
    } else if (mine && json.error === "already_generating" && json.projectId === mine) void follow(mine);
    else if (mine) await check(mine);
  };

  /**
   * Asks the price of `images` images first. Nothing that pays starts before a yes, and the yes is sent
   * with the request (`approved`), for exactly that job. If its images are being made already, it says so
   * and asks for nothing.
   */
  const askPrice = async (images: number, what: { title: string; confirm: string }, yes: (approved: { images: number; model: string }) => void) => {
    setPricing(true);
    setNote(null);
    setGenError(null);
    try {
      const id = projectIdRef.current;
      const query = new URLSearchParams({ price: String(images), model: spec.modelId, quality: spec.quality ?? "", ...(id ? { id } : {}) });
      const json = (await fetch(`/api/thumbs/generate?${query}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)) as { making?: boolean; price?: string } | null;
      if (json?.making && id) {
        setNote("This thumbnail's images are already being made, so nothing new was started or charged. They'll show here as they're saved.");
        void follow(id);
        return;
      }
      if (!json?.price) {
        setNote("RanknestAI couldn't work out the price, so nothing was started or paid for. Try again.");
        return;
      }
      const approved = { images, model: spec.modelId };
      setPriceAsk({ ...what, detail: `${json.price} They're saved in this thumbnail.`, yes: () => yes(approved) });
    } finally {
      setPricing(false);
    }
  };

  const generate = (countOverride?: number) => {
    const count = Math.max(1, countOverride ?? spec.variationCount);
    const more = (project?.variants.length ?? 0) > 0;
    const title = more ? `Make ${count === 1 ? "1 more variation" : `${count} more variations`}?` : `Make ${plural(count, "thumbnail variation")}?`;
    return askPrice(count, { title, confirm: more ? `Make ${count} more` : `Make ${count}` }, (approved) => void make(count, approved));
  };

  const make = async (count: number, approved: { images: number; model: string }) => {
    setBusy(true);
    setWaiting(count);
    // A draft that's being saved gets its id first, so its images go in that one.
    if (!projectIdRef.current && spec.templateId) await flush();
    await send({ id: projectIdRef.current, spec, count, approved }, count);
  };

  const send = async (body: { id: string | null; spec: ThumbSpec; count: number; approved: { images: number; model: string } }, count: number, tryAgain?: string) => {
    setBusy(true);
    setWaiting(count);
    setNote(null);
    setGenError(null);
    setQuestion(null);
    try {
      const res = await fetch("/api/thumbs/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, ...(tryAgain ? { tryAgain } : {}) }),
      });
      const json = (await res.json()) as Answer;
      if (!res.ok || !json.project) {
        await explain(res.status, json, {}, (token) => void send(body, count, token));
        return;
      }
      setProject(json.project);
      if (json.joined) setNote("These images were already being made, so nothing new was started or charged.");
      // Partial success still gets the full panel: 2 of 3 is a result worth keeping AND a
      // failure worth reading.
      if (json.partial?.length) {
        setGenError({
          errors: json.partial,
          provider: json.provider ?? spec.provider,
          model: json.model ?? spec.modelId,
          note: json.problem
            ? `It stopped early. ${json.problem.message} The images it made are below.`
            : `${json.partial.length} of ${count} variations failed. The rest are below.`,
        });
      }
      if (json.problem || unsettled.length) await check(json.project.id);
    } catch (err) {
      setGenError({
        detail: (err as Error).message || "The request never completed.",
        provider: spec.provider,
        model: spec.modelId,
        note: "Couldn't reach the server. It may still be generating — reload to check.",
      });
    } finally {
      setBusy(false);
      setWaiting(0);
    }
  };

  /** Refine one variation from its own row. Never fires on click alone. */
  const regenerate = (variant: ThumbVariant, direction: string, useSelf: boolean) => {
    const id = project?.id;
    if (!id) return Promise.resolve();
    return askPrice(1, { title: `Make variation ${variant.idx + 1} again?`, confirm: "Make it again" }, (approved) =>
      void remake(variant, {
        projectId: id,
        variantId: variant.id,
        spec,
        hint: VARIANT_HINTS[variant.idx % VARIANT_HINTS.length],
        direction,
        // Feeding the image back in is what makes this an EDIT rather than a fresh take.
        references: useSelf ? [variant.imageUrl] : [],
        approved,
      }),
    );
  };

  const remake = async (variant: ThumbVariant, body: object, tryAgain?: string) => {
    setCustomising(variant.id);
    setNote(null);
    setGenError(null);
    setQuestion(null);
    try {
      const res = await fetch("/api/thumbs/variant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, ...(tryAgain ? { tryAgain } : {}) }),
      });
      const json = (await res.json()) as Answer;
      if (!res.ok || !json.project) {
        const untouched = `Variation ${variant.idx + 1} could not be regenerated. The existing image is untouched.`;
        await explain(res.status, json, { note: untouched }, (token) => void remake(variant, body, token));
      } else {
        setProject(json.project);
        if (json.joined) setNote("This image was already being made, so nothing new was started or charged.");
        if (unsettled.length) await check(json.project.id);
      }
    } catch (err) {
      setGenError({
        detail: (err as Error).message,
        provider: spec.provider,
        model: spec.modelId,
        note: "Couldn't reach the server. It may still be generating — reload to check.",
      });
    } finally {
      setCustomising(null);
    }
  };

  /** Saves a kept image as a variation, or deletes it. It's free either way. */
  const changeKept = async (token: string, action: "save" | "delete"): Promise<KeptFailure> => {
    const id = project?.id;
    if (!id) return { message: "This isn't waiting here any more." };
    const answer = (await fetch("/api/thumbs/kept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: id, token, action }),
    })
      .then((r) => r.json())
      .catch(() => null)) as Answer | null;
    // Whatever was answered, the server says what's there now.
    await readVariants(id);
    await check(id);
    if (answer && !answer.error) return null;
    return { message: refusalText(answer) ?? "RanknestAI couldn't tell if that worked. Nothing was paid for. If it's still listed here, try again." };
  };
  const paidImages = useWaitingImages({
    items: unsettled,
    onSave: (token) => changeKept(token, "save"),
    onDelete: (token) => changeKept(token, "delete"),
  });

  /* ── template browsing ── */
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter((t) =>
      `${t.name} ${t.channel ?? ""} ${t.topic ?? ""}`.toLowerCase().includes(q),
    );
  }, [templates, query]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / TEMPLATES_PER_PAGE));
  const shown = filtered.slice(tPage * TEMPLATES_PER_PAGE, (tPage + 1) * TEMPLATES_PER_PAGE);
  useEffect(() => setTPage(0), [query]);

  const variants = project?.variants ?? [];
  const canContinue = page === 0 ? !!spec.templateId : !!spec.title.trim();

  // An error is above everything else in the scrolling area, so bring it into view.
  useEffect(() => {
    if (genError || note) scroller.current?.scrollTo({ top: 0 });
  }, [genError, note]);

  /** One paid run at a time. */
  const locked = busy || customising !== null || elsewhere || pricing || priceAsk !== null;
  const refineOf = (v: ThumbVariant) => refines[v.id] ?? NO_REFINE;
  const refineProps = (v: ThumbVariant) => ({
    variant: v,
    title: spec.title,
    refine: refineOf(v),
    onRefine: (patch: Partial<Refine>) => setRefines((all) => ({ ...all, [v.id]: { ...(all[v.id] ?? NO_REFINE), ...patch } })),
    busy: customising === v.id,
    locked,
    onRegenerate: () => void regenerate(v, refineOf(v).direction.trim(), refineOf(v).useSelf),
    onZoom: () => setZoomed(v),
  });

  const looking = page === 2 && variants.length > 0;
  const inspecting = looking && view !== "rows";
  const sel = inspecting ? (variants.find((v) => v.id === picked) ?? (narrow ? undefined : variants[0])) : undefined;
  const viewProps = { variants, sel: sel?.id, onPick: setPicked, redoing: customising };
  // In a small window it goes beside the pictures. Frame would put it below them, with no room left for either.
  const details = sel ? (
    <VariantDetails key={sel.id} {...refineProps(sel)} total={variants.length} onClose={narrow ? () => setPicked(null) : undefined} />
  ) : null;
  const isNew = !projectId && !variants.length;

  // The steps stay hidden until a saved one has loaded. A template picked before then would be saved
  // as a second draft, because this one's id isn't known yet.
  if (projectId && !project) {
    return (
      <Frame title="Thumb AI" tabs={<ToolLinks label="Thumb AI pages" links={THUMB_LINKS} />}>
        <PageTools />
        {missing ? (
          <Blank icon={ImageOff} title="This thumbnail couldn't be opened" role="alert">
            <p>It may have been deleted.</p>
            <div className="flex flex-wrap justify-center gap-2">
              <Link href="/ai/thumbnails/history" className="rn-btn rn-btn-pri">
                See your history
              </Link>
              <Link href={NEW} className="rn-btn">
                New thumbnail
              </Link>
            </div>
          </Blank>
        ) : (
          <Blank icon={LoaderCircle} role="status">
            <p>Opening the thumbnail…</p>
          </Blank>
        )}
      </Frame>
    );
  }

  return (
    <>
      <Frame
        flush
        title={isNew ? "New thumbnail" : spec.title.trim() || "Untitled thumbnail"}
        subtitle={isNew ? "Pick a reference design, describe what you want, then generate variations." : undefined}
        meta={!isNew && project ? [shortDate(project.createdAt) && `Made ${shortDate(project.createdAt)}`, template && `from “${template.name}”`].filter(Boolean).join(", ") : undefined}
        tabs={<ToolLinks label="Thumb AI pages" links={THUMB_LINKS} current={project || projectId ? undefined : NEW} />}
        inspector={narrow ? null : details}
        inspectorLabel="Selected variation"
      >
        <div className="flex min-h-0 flex-1 flex-col text-xs">
          <div className="flex min-h-8 shrink-0 flex-wrap items-center justify-between gap-2 px-4 pb-2.5">
            <Steps
              // Preview is where generation HAPPENS, so it unlocks once the details are
              // sufficient — not once variants already exist, which would make the step you
              // need in order to generate unreachable until after you had generated.
              steps={[
                { label: PAGES[0], open: true },
                { label: PAGES[1], open: !!spec.templateId },
                { label: PAGES[2], open: !!spec.templateId && !!spec.title.trim() },
              ]}
              current={page}
              onStep={goto}
            />
            {page === 1 && (
              <Segmented
                label="View"
                options={[
                  { value: "form", label: "Form", icon: SlidersHorizontal },
                  { value: "plan", label: "Layout plan", icon: LayoutTemplate },
                ]}
                value={form}
                onChange={setForm}
              />
            )}
            {looking && <Segmented label="View" options={VARIANT_VIEWS} value={view} onChange={setView} />}
          </div>

          {/* Adding uses the CURRENT settings, so changing the model on the Details page
              and coming back here is how you compare models side by side. The row
              names the model precisely so that is obvious rather than assumed. */}
          {looking && (
            <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 pb-2.5">
              <h2 aria-live="polite" className="font-semibold text-ink tabular-nums">
                {plural(variants.length, "variation")}
              </h2>
              <span className="ml-auto flex min-w-0 flex-wrap items-center gap-1.5 text-ink2">
                Add with
                <SiteIcon site={spec.provider === "openrouter" ? "openrouter.ai" : "openai.com"} size={14} />
                <span className="min-w-0 truncate font-medium text-ink">{spec.modelId}</span>
                {`· ${spec.aspectRatio}`}
              </span>
              <button type="button" onClick={() => void generateMore(1)} disabled={locked} className="rn-btn">
                {busy ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Plus aria-hidden />} 1 more
              </button>
              <button type="button" onClick={() => void generateMore(spec.variationCount)} disabled={locked} className="rn-btn">
                {busy ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <RefreshCw aria-hidden />} {spec.variationCount} more
              </button>
            </div>
          )}

          <div className="mb-3 flex min-h-0 flex-1">
          {/* Room at the end for the corner buttons, which sit just above the bar. */}
          <div ref={scroller} className={`flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pt-0.5 *:shrink-0 ${sel ? "pb-4" : "pb-14"}`}>
            {genError && <ErrorPanel error={genError} onDismiss={() => setGenError(null)} />}
            {note && <Notice onDismiss={() => setNote(null)}>{note}</Notice>}
            {elsewhere && (
              <Notice>
                <StatusMark tone="mid" wrap>
                  This thumbnail&apos;s images are being made. They&apos;ll show here as they&apos;re saved.
                </StatusMark>
              </Notice>
            )}
            {paidImages.list}

            {/* ─────────────── 1. Template ─────────────── */}
            {page === 0 && (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="relative block min-w-56 flex-1">
                    <span className="sr-only">Search your templates</span>
                    <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink3" />
                    <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search your templates by title, channel or topic" className="rn-in pl-8" />
                  </label>
                  <span aria-live="polite" className="text-ink2 tabular-nums">
                    {plural(filtered.length, "template")}
                  </span>
                </div>

                {loadingTemplates ? (
                  <Blank icon={LoaderCircle} role="status">
                    <p>Loading your templates…</p>
                  </Blank>
                ) : filtered.length === 0 ? (
                  <Blank title={templates.length ? "Nothing matches that search" : "Your template library is empty"}>
                    <Link href="/ai/thumbnails" className={`rounded-sm font-medium text-acc-ink hover:underline ${FOCUS}`}>
                      Go to the library to add some
                    </Link>
                  </Blank>
                ) : (
                  <>
                    <ul className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-4">
                      {shown.map((t) => {
                        const active = spec.templateId === t.id;
                        return (
                          <li key={t.id} className="flex">
                            <button
                              type="button"
                              aria-pressed={active}
                              // Picking a template IS the decision this page exists for, so it
                              // moves on. Requiring a second click on "Details" made the choice
                              // feel like it had not registered.
                              onClick={() => {
                                // setSpec is async, so this must NOT save from the render's `spec`.
                                // The autosave reads specRef, which the next render updates.
                                setSpec((s) => ({ ...s, templateId: t.id }));
                                setPage(1);
                                scroller.current?.scrollTo({ top: 0 });
                              }}
                              className={`flex w-full cursor-pointer flex-col rounded-lg bg-panel text-left hover:bg-raise ${FOCUS} ${active ? "border border-acc outline outline-acc" : "border border-line"}`}
                            >
                              <span className="relative block w-full">
                                <Picture src={ownPicture(t.cover)} className="block aspect-video w-full rounded-t-[7px] object-cover" />
                                {active && (
                                  <span aria-hidden className="absolute top-2 right-2 flex size-5 items-center justify-center rounded-full bg-acc text-on-acc">
                                    <Check className="size-3.5" />
                                  </span>
                                )}
                              </span>
                              <span className="flex flex-col gap-0.5 px-3 pt-2 pb-2.5">
                                <span className="line-clamp-2 font-medium text-ink">{t.name}</span>
                                <span className="truncate text-[11px] leading-4 text-ink2">{t.channel || (t.origin === "upload" ? "Upload" : "YouTube")}</span>
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                    <Pager page={tPage} pageCount={pageCount} onChange={setTPage} />
                  </>
                )}
              </>
            )}

            {/* ─────────────── 2. Details ─────────────── */}
            {page === 1 && form === "plan" && <LayoutPlan spec={spec} onChange={setSpec} />}
            {page === 1 && form === "form" && (
              <div className="grid items-start gap-3.5 min-[1200px]:grid-cols-[minmax(0,1fr)_340px]">
                <div className="flex min-w-0 flex-col gap-3.5">
                  {template && (
                    <section aria-label="Styled after" className="flex items-center gap-3 rounded-lg border border-line bg-panel px-4 py-2.5">
                      <Picture src={ownPicture(template.cover)} className="block aspect-video w-[84px] shrink-0 object-cover" eager />
                      <div className="min-w-0 flex-1">
                        <p className="text-[11px] leading-4 text-ink2">Styled after</p>
                        <p className="truncate text-[13px] leading-5 font-semibold text-ink">{template.name}</p>
                      </div>
                      <button type="button" onClick={() => goto(0)} className="rn-btn">
                        Change
                      </button>
                    </section>
                  )}

                  <Panel title="Headline" note="Six words or fewer — more stops being readable at sidebar size.">
                    <label className="rn-label">
                      Headline text
                      <input value={spec.title} onChange={(e) => setSpec((s) => ({ ...s, title: e.target.value }))} placeholder="I BUILT THIS IN A DAY" className="rn-in" />
                    </label>
                    {spec.title.trim() && trimTitle(spec.title) !== spec.title.trim() && (
                      <StatusMark tone="mid" wrap className="text-[11px]">
                        Will render as “{trimTitle(spec.title)}”
                      </StatusMark>
                    )}
                    <TextDesigner
                      value={spec.textStyle}
                      headline={spec.title}
                      brandColors={spec.textStyle.colors}
                      onChange={(patch) => setSpec((s) => ({ ...s, textStyle: { ...s.textStyle, ...patch } }))}
                    />
                  </Panel>

                  <Panel
                    title="People"
                    note="Each person gets their own photo, expression, clothing and placement."
                    action={
                      spec.persons.length < MAX_PERSONS ? (
                        <button type="button" onClick={() => setSpec((s) => ({ ...s, persons: [...s.persons, newPerson("top-left")] }))} className="rn-btn">
                          <Plus aria-hidden /> Add person
                        </button>
                      ) : null
                    }
                  >
                    {spec.persons.map((person, i) => (
                      <PersonCard
                        key={person.id}
                        person={person}
                        index={i}
                        total={spec.persons.length}
                        uploading={uploading === person.id}
                        expressions={EXPRESSIONS}
                        clothing={CLOTHING}
                        onChange={(patch) => patchPerson(person.id, patch)}
                        onRemove={() => setSpec((s) => ({ ...s, persons: s.persons.filter((p) => p.id !== person.id) }))}
                        onUpload={(files) => void uploadFor(files, person.id, (urls) => patchPerson(person.id, { imageRef: urls[0] }))}
                      />
                    ))}
                    {spec.persons.length === 0 && (
                      <button type="button" onClick={() => setSpec((s) => ({ ...s, persons: [newPerson("center-right")] }))} className="rn-btn border-dashed">
                        No people in this thumbnail — add one
                      </button>
                    )}
                  </Panel>

                  <Panel title="Background" note="Describe the scene behind everything else.">
                    <label className="rn-label">
                      Scene
                      <textarea
                        value={spec.background.prompt}
                        onChange={(e) => setSpec((s) => ({ ...s, background: { prompt: e.target.value } }))}
                        rows={3}
                        placeholder="A bright modern workshop, tools on a pegboard wall, slightly out of focus"
                        className="rn-in resize-y"
                      />
                    </label>
                  </Panel>

                  <Panel title="Screenshots" note="Optional product shots or captures, composited as clean panels. Up to 6.">
                    <div className="flex flex-wrap items-start gap-2.5">
                      {spec.extras.screenshots.map((url, i) => (
                        <div key={url} className="relative">
                          <Picture src={ownPicture(url)} alt={`Screenshot ${i + 1}`} className="block h-16 w-24 border border-line2 object-cover" eager />
                          <button
                            type="button"
                            onClick={() => setSpec((s) => ({ ...s, extras: { ...s.extras, screenshots: s.extras.screenshots.filter((x) => x !== url) } }))}
                            aria-label={`Remove screenshot ${i + 1}`}
                            title="Remove"
                            className={`absolute top-1 right-1 flex size-6 cursor-pointer items-center justify-center rounded-[5px] bg-panel text-ink2 hover:bg-line hover:text-ink ${FOCUS}`}
                          >
                            <X aria-hidden className="size-3.5" />
                          </button>
                        </div>
                      ))}
                      <label className="flex h-16 w-24 cursor-pointer flex-col items-center justify-center gap-1 border border-dashed border-line2 text-[11px] text-ink2 hover:text-ink has-focus-visible:outline-2 has-focus-visible:outline-offset-1 has-focus-visible:outline-acc">
                        {uploading === "shots" ? (
                          <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
                        ) : (
                          <ImagePlus aria-hidden className="size-4" />
                        )}
                        {uploading === "shots" ? "Uploading…" : "Add"}
                        <input
                          type="file"
                          accept="image/*"
                          multiple
                          aria-label="Add screenshots"
                          onChange={(e) =>
                            void uploadFor(e.target.files, "shots", (urls) =>
                              setSpec((s) => ({
                                ...s,
                                extras: { ...s.extras, screenshots: [...s.extras.screenshots, ...urls].slice(0, 6) },
                              })),
                            )
                          }
                          className="sr-only"
                        />
                      </label>
                    </div>
                    {spec.extras.screenshots.length > 0 && (
                      <Field label="Where to place them">
                        <PositionPicker
                          label="Where to place the screenshots"
                          value={spec.extras.screenshotPosition}
                          onChange={(p) => setSpec((s) => ({ ...s, extras: { ...s.extras, screenshotPosition: p } }))}
                        />
                      </Field>
                    )}
                  </Panel>
                </div>

                {/* the second column */}
                <div className="flex min-w-0 flex-col gap-3.5">
                  <Panel title="Image style">
                    <OptionSelect
                      label="Image style"
                      value={spec.extras.stylePreset}
                      onChange={(v) => setSpec((s) => ({ ...s, extras: { ...s.extras, stylePreset: v } }))}
                      options={STYLE_PRESETS}
                    />
                  </Panel>

                  {template && (
                    <Panel title="Match the template" note="Copy these from the reference instead of authoring them.">
                      <Tick
                        checked={MATCH_ELEMENTS.every((e) => spec.matchTemplate[e.k])}
                        onChange={(ev) => {
                          const on = ev.target.checked;
                          setSpec((s) => ({
                            ...s,
                            matchTemplate: MATCH_ELEMENTS.reduce((acc, e) => ({ ...acc, [e.k]: on }), { ...s.matchTemplate }),
                          }));
                        }}
                      >
                        <span className="font-medium">Match everything</span>
                      </Tick>
                      {MATCH_ELEMENTS.map((e) => (
                        <Tick
                          key={e.k}
                          checked={spec.matchTemplate[e.k]}
                          onChange={(ev) => setSpec((s) => ({ ...s, matchTemplate: { ...s.matchTemplate, [e.k]: ev.target.checked } }))}
                        >
                          <span className="block">{e.l}</span>
                          <span className="block text-[11px] leading-4 text-ink2">{e.hint}</span>
                        </Tick>
                      ))}
                      <p className="text-[11px] leading-4 text-ink2">Wording and faces are never copied — your words, your people, their design.</p>
                    </Panel>
                  )}

                  <Panel title="Model" note="Only models that accept reference images." flush>
                    <ModelPicker
                      value={spec.modelId}
                      variationCount={spec.variationCount}
                      onChange={(m) => {
                        setChosenModel(m);
                        setSpec((s) => ({
                          ...s,
                          modelId: m.id,
                          provider: m.provider,
                          // Never leave a count the chosen model cannot deliver.
                          variationCount: Math.min(s.variationCount, Math.max(m.maxN, 1)),
                          // Carry the current fidelity across only if the new model accepts it;
                          // otherwise fall to that model's own middle option rather than its max.
                          quality: m.qualities.includes(s.quality) ? s.quality : middleOf(m.qualities),
                          resolution: m.resolutions.includes(s.resolution)
                            ? s.resolution
                            : middleOf(m.resolutions),
                        }));
                      }}
                      onLoaded={setChosenModel}
                    />
                  </Panel>

                  {chosenModel && (chosenModel.qualities.length > 0 || chosenModel.resolutions.length > 0) && (
                    <Panel title="Output quality" note={`What ${chosenModel.name ?? "this model"} accepts.`}>
                      {chosenModel.qualities.length > 0 && (
                        <Choices
                          label="Quality"
                          options={chosenModel.qualities.map((q) => ({ value: q, label: q.charAt(0).toUpperCase() + q.slice(1) }))}
                          value={spec.quality}
                          onChange={(q) => setSpec((s) => ({ ...s, quality: q }))}
                        />
                      )}
                      {chosenModel.resolutions.length > 0 && (
                        <Choices
                          label="Resolution"
                          options={chosenModel.resolutions.map((r) => ({ value: r, label: r }))}
                          value={spec.resolution}
                          onChange={(r) => setSpec((s) => ({ ...s, resolution: r }))}
                        />
                      )}
                      <p className="text-[11px] leading-4 text-ink2">
                        Higher costs more and takes longer. A thumbnail is judged at about 120px wide, so the top setting is rarely worth it.
                      </p>
                    </Panel>
                  )}

                  <Panel title="Aspect ratio">
                    <Choices
                      label="Aspect ratio"
                      hideLabel
                      options={ASPECT_RATIOS.map((r) => ({ value: r.v, label: r.v, title: r.l }))}
                      value={spec.aspectRatio}
                      onChange={(r) => setSpec((s) => ({ ...s, aspectRatio: r }))}
                    />
                  </Panel>

                  <Panel title="Brand colours">
                    <BrandColors
                      colors={spec.textStyle.colors}
                      property={property}
                      onChange={(colors) => setSpec((s) => ({ ...s, textStyle: { ...s.textStyle, colors } }))}
                    />
                  </Panel>

                  <Panel title="Accessories" note="Kept clear of faces and the headline.">
                    <ChipMultiSelect
                      label="Accessories"
                      selected={spec.extras.accessories}
                      options={ACCESSORIES}
                      placeholder="Type your own and press Enter"
                      onChange={(accessories) => setSpec((s) => ({ ...s, extras: { ...s.extras, accessories } }))}
                    />
                  </Panel>

                  <Panel title="Variations" note="Each gets a different composition.">
                    <Choices
                      label="Variations"
                      hideLabel
                      options={Array.from({ length: MAX_VARIATIONS }, (_, i) => ({ value: i + 1, label: String(i + 1) }))}
                      value={spec.variationCount}
                      onChange={(n) => setSpec((s) => ({ ...s, variationCount: n }))}
                    />
                    <p className="text-[11px] leading-4 text-ink2">More variations cost proportionally more and take longer.</p>
                  </Panel>

                  <details className="rounded-lg border border-line bg-panel px-4 py-3">
                    <summary className={`cursor-pointer rounded-sm font-semibold text-ink hover:text-acc-ink ${FOCUS}`}>Preview the prompt</summary>
                    <p className="mt-2 leading-[18px] text-ink2 [overflow-wrap:anywhere]">
                      {buildThumbPrompt(spec, {
                        hasTemplate: !!template,
                        photoOrdinals: spec.persons.map((p, i) => (p.imageRef ? i : undefined)),
                        screenshotCount: spec.extras.screenshots.length,
                      })}
                    </p>
                  </details>
                </div>
              </div>
            )}

            {/* ─────────────── 3. Preview ─────────────── */}
            {page === 2 &&
              (variants.length === 0 && busy ? (
                Array.from({ length: waiting }, (_, i) => <GeneratingRow key={`gen-${i}`} index={i} total={waiting} />)
              ) : variants.length === 0 ? (
                <Blank icon={Wand2} title={`Ready to generate ${plural(spec.variationCount, "variation")}`}>
                  <p className="max-w-[52ch]">
                    Each one gets a different composition, so you have a real choice rather than near-identical images. This takes a couple of minutes.
                  </p>
                  <button type="button" onClick={() => void generate()} disabled={locked || !spec.title.trim()} className="rn-btn rn-btn-pri mt-1">
                    {`Generate ${spec.variationCount}`}
                  </button>
                </Blank>
              ) : (
                <>
                  {view === "sheet" ? (
                    <ContactSheet {...viewProps} waiting={waiting} />
                  ) : view === "small" ? (
                    <SmallSizes {...viewProps} />
                  ) : view === "compare" ? (
                    <Compare {...viewProps} pair={pair} onPair={setPair} />
                  ) : (
                    <>
                      {variants.map((v) => (
                        <VariantRow key={v.id} {...refineProps(v)} />
                      ))}
                      {busy && Array.from({ length: waiting }, (_, i) => <GeneratingRow key={`gen-${i}`} index={i} total={waiting} />)}
                    </>
                  )}
                  <p className="text-[11px] leading-4 text-ink2">
                    {view === "rows" ? "Each row refines only that image." : "Refining changes only the selected image."} Changes on the Details page
                    apply too — go back, adjust, then regenerate.
                  </p>
                </>
              ))}
          </div>
          {narrow && details && (
            <aside aria-label="Selected variation" className="mr-4 w-[264px] shrink-0 overflow-y-auto rounded-lg border border-line bg-panel">
              {details}
            </aside>
          )}
          </div>

          <StepBar panel={!!sel && !narrow}>
            <button type="button" onClick={() => (page === 0 ? router.push("/ai/thumbnails") : goto(page - 1))} className="rn-btn">
              <ArrowLeft aria-hidden /> {page === 0 ? "Library" : PAGES[page - 1]}
            </button>
            <span className="text-ink2 tabular-nums">
              Step {page + 1} of {PAGES.length}
            </span>
            {page < 2 && (
              // On a wrapper, because a button that's off shows no tooltip in some browsers.
              <span className="ml-auto" title={canContinue ? undefined : page === 0 ? "Pick a template first" : "Type a headline first"}>
                <button type="button" onClick={() => goto(page + 1)} disabled={!canContinue} className="rn-btn rn-btn-pri">
                  {PAGES[page + 1]} <ArrowRight aria-hidden />
                </button>
              </span>
            )}
          </StepBar>
        </div>
      </Frame>

      <Lightbox variant={zoomed} title={spec.title} onClose={() => setZoomed(null)} />
      {priceAsk ? (
        <ConfirmDialog
          title={priceAsk.title}
          detail={priceAsk.detail}
          confirmLabel={priceAsk.confirm}
          tone="primary"
          onConfirm={() => {
            setPriceAsk(null);
            priceAsk.yes();
          }}
          onCancel={() => setPriceAsk(null)}
        />
      ) : question ? (
        <SecondCharge
          certain={question.certain}
          message={question.message}
          onAnswer={(yes) => {
            setQuestion(null);
            if (yes && !locked) question.yes();
          }}
        />
      ) : (
        paidImages.dialog
      )}
    </>
  );
}

/** Chips, one of them always chosen. */
function Choices<V extends string | number>({
  label,
  hideLabel = false,
  options,
  value,
  onChange,
}: {
  label: string;
  hideLabel?: boolean;
  options: { value: V; label: string; title?: string }[];
  value: V;
  onChange: (value: V) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-1.5">
      {!hideLabel && (
        <p aria-hidden className="text-[11px] leading-4 text-ink2">
          {label}
        </p>
      )}
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => (
          <button key={o.value} type="button" aria-pressed={o.value === value} title={o.title} onClick={() => onChange(o.value)} className={`rn-chip ${FOCUS}`}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}
