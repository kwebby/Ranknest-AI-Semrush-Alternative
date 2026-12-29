"use client";

/**
 * The composer: write a post, a thread or a video script.
 *
 * Three modes because they are three different jobs. A post is one block of text under a
 * character limit; a thread is an ordered list of posts where each must stand alone; a video is
 * a script with a hook, beats and what is on screen. Sharing one editor across all three would
 * make each of them worse.
 *
 * Threads use one text box per post rather than a rich editor: X renders no formatting, so a
 * block editor would show the user styling that disappears the moment they publish. What the
 * medium actually needs is post boundaries, and those are explicit here.
 *
 * The Score view shows the same draft, with the study's own numbers beside it. The view stays out
 * of the address on purpose: the address also says which draft, idea or template to load, and
 * changing it would load that again over what the user has written since.
 *
 * What's being written is kept outside this page (./composer/work), so leaving, reloading, or a save
 * that fails or is still running never loses it. Nothing can be written until a saved draft has loaded:
 * saving before that would replace all of it with what's on screen.
 *
 * Scoring as you type is free. Writing from a source (./composer/SourceRail) and making a picture
 * (./composer/ImageBox) cost money, and only start from their own buttons.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ChartColumn, Check, ChevronLeft, ChevronRight, Clock, Columns3, Copy, ExternalLink, FileText, Film, GripVertical, ImageIcon, Plus, Save, X as XIcon,
} from "lucide-react";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Segmented, type SegmentedOption } from "@/components/v2/Segmented";
import { StatusMark } from "@/components/v2/StatusMark";
import { DEFAULT_SETTINGS, type XIdea, type XTemplate } from "@/lib/x/types";
import type { XPopulation, XScore } from "@/lib/x/score/types";
import { blank, canSave, inMode, KIND_WORDS, nameOf, newPart, replaces, savedOf, withIdea, withResult, withTemplate, withText, type Content } from "./composer/content";
import { ImageBox, type ImageModelOption } from "./composer/ImageBox";
import { FeatureTable, ScoreStrips } from "./composer/ScoreView";
import { SourceRail, type ComposeMode, type ComposeResult } from "./composer/SourceRail";
import type { Study } from "./composer/study";
import { landDoc, restoreDoc } from "./composer/docBox";
import {
  acceptOffer, askPicture, askWriting, checkWork, discardWork, editWork, fetchDraft, holdWork, isUnsaved, landMade, landPicture, landResult, newerPlan, offers, onSaved,
  openDraft, pictureFrom, picturePlace, planWork, replaceTheirs, restoreWork, saveAsNewDraft, saveWork, seedWork, startWork, unsavedWork, works,
  writingFrom, writingPlace, type Offer, type Work,
} from "./composer/work";
import { useKept } from "./kept";
import { pageOf, reused, usePaid, type PaidView, type Result } from "./paid";
import { PaidWork } from "./PaidWork";
import { isStale, planFromAddress } from "./logic";
import { PostPicture } from "./pictures";
import { ScoreNote, ScorePanel } from "./ScorePanel";
import { read, send } from "./send";
import { Busy, Button, Card, CardHead, ConfirmDialog, Empty, Field, FOCUS, IconButton, inputClass, Notice, Spinner, timeAgo } from "./ui";
import { useXProfile } from "./useXProfile";
import { XPostPreview } from "./XPostPreview";
import { profileHref, XShell, XWaiting } from "./XShell";

const MODES: SegmentedOption<ComposeMode>[] = [
  { value: "post", label: "Post", icon: FileText },
  { value: "thread", label: "Thread", icon: GripVertical },
  { value: "video", label: "Video", icon: Film },
];

const VIEWS: PageView<"write" | "score">[] = [
  { value: "write", label: "Write", icon: Columns3 },
  { value: "score", label: "Score", icon: ChartColumn },
];

/** X counts every URL as a flat 23 characters, and CJK/emoji as 2. */
function weightedLength(text: string): number {
  const light = (cp: number) =>
    cp <= 0x10ff || (cp >= 0x2000 && cp <= 0x200d) || (cp >= 0x2010 && cp <= 0x201f) || (cp >= 0x2032 && cp <= 0x2037);
  let n = 0;
  for (const part of text.split(/(https?:\/\/[^\s]+)/g)) {
    if (/^https?:\/\//.test(part)) { n += 23; continue; }
    for (const ch of part) n += light(ch.codePointAt(0) ?? 0) ? 1 : 2;
  }
  return n;
}

/** The characters X counts, and how far over its limit they go. */
function Count({ text }: { text: string }) {
  const n = weightedLength(text);
  return n > 280 ? (
    <StatusMark tone="bad" className="font-semibold tabular-nums">
      {n}/280, {n - 280} over
    </StatusMark>
  ) : (
    <span className="text-ink2 tabular-nums">{n}/280</span>
  );
}

/** One of the composer's columns. Each scrolls by itself. */
const Column = ({ label, className, children }: { label: string; className: string; children: ReactNode }) => (
  <div role="region" aria-label={label} className={`flex flex-col gap-3 overflow-y-auto px-0.5 pt-0.5 pb-(--tools-room) *:shrink-0 ${className}`}>
    {children}
  </div>
);

/** The words that are scored. */
const wordsOf = (c: Content): string =>
  c.mode === "thread" ? c.parts.map((p) => p.text).filter(Boolean).join("\n\n") : c.mode === "video" ? `${c.video.hook}\n\n${c.video.script}` : c.post.text;

const picturesIn = (c: Content): number => (c.mode === "thread" ? c.parts : c.mode === "post" ? [c.post] : []).reduce((n, p) => n + p.images.length, 0);

export function ComposerPage({ handle, study }: { handle: string; study: Study }) {
  const params = useSearchParams();
  const { profile, owner, property, loading } = useXProfile(handle);

  // How this page was opened. Coming back the same way finds what was being written.
  const search = params.toString();
  useKept(works);
  useKept(offers);
  const [id, setId] = useState<string | null>(null);
  const [opening, setOpening] = useState<"loading" | "failed" | "gone">("loading");
  const [again, setAgain] = useState(0);
  // Unsaved changes from before, now back on screen.
  const [back, setBack] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState<Work | null>(null);
  // What saving would erase, while the user is asked about it, and whether that's a newer version.
  const [replacing, setReplacing] = useState<{ detail: string; newer: boolean } | null>(null);
  const [offerProblem, setOfferProblem] = useState<string | null>(null);
  /** A save of something else that has worked. Otherwise the user might save it again. */
  const [savedNote, setSavedNote] = useState<{ property: string; text: string } | null>(null);
  const open = works.get(id);
  const work = open?.property === property ? open : null;
  const [partCount, setPartCount] = useState(5);

  const [templates, setTemplates] = useState<XTemplate[]>([]);
  const [ideas, setIdeas] = useState<XIdea[]>([]);
  const [models, setModels] = useState<ImageModelOption[]>([]);
  // With the work it's for, so one draft's score is never shown or saved with another's.
  const [scores, setScores] = useState<{ id: string; reach: XScore; saves: XScore } | null>(null);
  const score = scores && scores.id === work?.id ? scores : null;
  const [copied, setCopied] = useState(false);
  // Per-box copy state, keyed by box: "post", "video", or a thread post's id.
  const [copiedBox, setCopiedBox] = useState<string | null>(null);

  async function copyBox(key: string, value: string) {
    if (!value.trim()) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedBox(key);
      setTimeout(() => setCopiedBox((k) => (k === key ? null : k)), 1600);
    } catch { /* clipboard permission denied */ }
  }
  const [tplPage, setTplPage] = useState(0);
  const [view, setView] = useState<"write" | "score">("write");
  // Which thread posts have their image box open. Toggled by the image button on each post.
  const [imageOpen, setImageOpen] = useState<Record<string, boolean>>({});
  const scoreTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const settings = { ...DEFAULT_SETTINGS, ...(profile?.settings ?? {}) };
  // "Offer image generation" in Settings. Off hides the image box here entirely, as it says.
  const offerImages = settings.imagesEnabled;

  /* --------------------------------------------------------------- data load */
  const load = useCallback(async () => {
    const [t, i, m] = await Promise.all([
      read<{ templates?: XTemplate[] }>("/api/x/templates"),
      read<{ ideas?: XIdea[] }>(`/api/x/ideas?property=${encodeURIComponent(property)}`),
      read<{ groups?: { provider: "openai" | "openrouter"; models?: { id: string; name: string }[] }[] }>("/api/image-models"),
    ]);
    if (t) setTemplates(t.templates ?? []);
    if (i) setIdeas(i.ideas ?? []);
    if (m) setModels((m.groups ?? []).flatMap((g) => (g.models ?? []).map((x) => ({ id: x.id, name: x.name, provider: g.provider }))));
  }, [property]);

  useEffect(() => { if (property) void load(); }, [property, load]);

  /*
   * What to write: unsaved changes from before, else the draft the calendar or a card sent us here for
   * (?draft=…), else something new. Only when the page is opened another way, never while it's open.
   */
  useEffect(() => {
    let current = true;
    const query = new URLSearchParams(search);
    const draft = query.get("draft");
    const show = (next: string) => {
      const w = works.get(next);
      setId(next);
      setBack(w && isUnsaved(w) && !w.saving ? next : null);
    };
    setId(null);
    setOpening("loading");
    restoreWork(property);
    restoreDoc(property);
    const kept = unsavedWork(property).find((w) => (draft ? w.draftId === draft : w.from === search));
    if (kept) {
      show(kept.id);
      void checkWork(kept.id);
    } else if (draft) {
      void fetchDraft(property, draft).then((d) => {
        if (!current) return;
        if (d) show(openDraft(search, d));
        else setOpening(d === null ? "gone" : "failed");
      });
    } else {
      const mode = MODES.find((m) => m.value === query.get("mode"))?.value;
      show(startWork(property, search, blank(mode, planFromAddress(query.get("at")))));
    }
    return () => {
      current = false;
    };
  }, [property, search, again]);

  /** The work on this page, for what arrives late. Null once the page has gone. */
  const onScreen = useRef<string | null>(null);
  useEffect(() => {
    if (!id) return;
    onScreen.current = id;
    const release = holdWork(id);
    return () => {
      onScreen.current = null;
      release();
    };
  }, [id]);

  useEffect(() => onSaved((saved) => {
    const text = `“${saved.name}”, which you had open before, is saved as #${saved.seq}.`;
    setSavedNote(saved.id === onScreen.current ? null : { property: saved.property, text });
  }), []);

  /* What was asked for before this page was left. Each result goes where it was asked for. */
  const land = (job: PaidView, r: Result) => {
    if (job.kind === "read") return landDoc(property, String(r.text ?? ""), job.id);
    if (job.kind === "picture") return void (typeof r.url === "string" && landMade(property, pictureFrom(job.place), r.url, job.id));
    const mode = MODES.find((m) => m.value === r.mode)?.value ?? "post";
    const asked = writingFrom(job.place) ?? { id: "", mode, mark: "" };
    landResult({
      property, asked, job: job.id, still: null, onScreen: onScreen.current, next: (c) => withResult(c, r as ComposeResult, asked.mode),
      note: `${job.label}, asked for ${timeAgo(new Date(job.startedAt).toISOString())}. Nothing more was paid for.`,
    });
  };
  // Only once there's somewhere to put it.
  const paid = usePaid(work ? property : "", (job) => pageOf(job) === "composer", land);

  /* A template or idea can arrive as a query param from the other pages. It's used once, and never over
     anything that has been written since. */
  const seeded = work?.fresh && work.from === search ? work.id : null;
  useEffect(() => {
    if (!seeded) return;
    const query = new URLSearchParams(search);
    const t = templates.find((x) => x.id === query.get("template"));
    const i = ideas.find((x) => x.id === query.get("idea"));
    if (t) seedWork(seeded, (c) => ({ ...c, title: t.name, post: { ...c.post, text: t.skeleton } }));
    if (i) seedWork(seeded, (c) => withIdea(c, i));
  }, [seeded, search, templates, ideas]);

  // Only when the browser couldn't keep a copy, which is what a reload brings back.
  const atRisk = works.all().some((w) => !w.copied && isUnsaved(w));
  useEffect(() => {
    if (!atRisk) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [atRisk]);

  /* ------------------------------------------------------------------ scoring */
  const content = work?.content ?? null;
  const scoredId = work?.id;
  const scored = useMemo(() => (content ? wordsOf(content) : ""), [content]);
  const isThread = content?.mode === "thread";
  const mediaCount = content ? picturesIn(content) : 0;

  useEffect(() => {
    if (scoreTimer.current) clearTimeout(scoreTimer.current);
    if (!scored.trim() || !scoredId) { setScores(null); return; }
    // Not once the words have changed, or other work is on screen.
    let old = false;
    scoreTimer.current = setTimeout(() => {
      void send<{ reach: XScore; saves: XScore }>("POST", "/api/x/score", {
        text: scored,
        isThread,
        mediaCount,
        externalUrls: scored.match(/https?:\/\/[^\s]+/g) ?? [],
        followers: owner?.followers ?? null,
      }).then((r) => {
        if (r.ok && !old) setScores({ ...r.data, id: scoredId });
      });
    }, 350);
    return () => {
      old = true;
      if (scoreTimer.current) clearTimeout(scoreTimer.current);
    };
  }, [scored, scoredId, isThread, mediaCount, owner?.followers]);

  /* ------------------------------------------------------------------ actions */
  const bands = score ? { reach: score.reach.band, saves: score.saves.band } : null;

  if (!profile) return <XWaiting handle={handle} loading={loading} />;

  if (!work) {
    const draftHref = `${profileHref(handle, "compose")}`;
    return (
      <XShell profile={profile} owner={owner} title="Composer" subtitle="Write it, see it as X will render it, and score it before you post.">
        {opening === "loading" ? (
          <Busy>Opening…</Busy>
        ) : opening === "gone" ? (
          <Empty title="That draft isn't here any more" action={<Link href={draftHref} className="rn-btn rn-btn-pri">Write something new</Link>}>
            It may have been deleted. Nothing has been changed.
          </Empty>
        ) : (
          <Empty title="That draft didn't open" action={<Button variant="primary" onClick={() => setAgain((n) => n + 1)}>Try again</Button>}>
            RanknestAI couldn&apos;t read it. Nothing has been changed, and it&apos;s still saved.
          </Empty>
        )}
      </XShell>
    );
  }

  const { mode, title, post, parts, video } = work.content;
  const text = post.text;
  const videoMode = video.mode;
  const edit = (next: (c: Content) => Content) => editWork(work.id, next);
  /** Keeps this work until a paid result has arrived, even if the page is left first. */
  const awaiting = () => holdWork(work.id);
  const isRunning = (job: PaidView) => job.state === "running";
  const writing = paid.jobs.some((job) => isRunning(job) && writingFrom(job.place)?.id === work.id);
  const reading = paid.jobs.some((job) => isRunning(job) && job.kind === "read");
  const making = (part: string) =>
    paid.jobs.some((job) => {
      const at = isRunning(job) ? pictureFrom(job.place) : null;
      return at?.id === work.id && at.part === part;
    });
  // The others are shown where they belong.
  const elsewhere = paid.jobs.filter((job) => !isRunning(job) || (job.kind !== "read" && writingFrom(job.place)?.id !== work.id && pictureFrom(job.place)?.id !== work.id));
  const offered = offers.all().filter((o) => o.property === property);
  const made = (part: string) => {
    const asked = askPicture(work, part);
    return {
      place: picturePlace(asked),
      making: making(part),
      onEnd: paid.check,
      onMade: (url: string, job: string | undefined) => landMade(property, asked, url, job),
    };
  };
  const asking = askWriting(work);

  async function dropOffer(offer: Offer) {
    setOfferProblem(null);
    const r = await send("POST", "/api/x/paid", { property, id: offer.id, action: "taken" });
    if (r.ok || r.status === 404) offers.remove(offer.id);
    else setOfferProblem(r.reason);
  }
  const newer = newerPlan(work);
  const unsaved = isUnsaved(work);
  const others = unsavedWork(property).filter((w) => w.id !== work.id);

  function save() {
    const erased = replaces(work!.content, work!.saved);
    if (erased) setReplacing({ detail: erased, newer: false });
    else void saveWork(work!.id, bands);
  }

  /** The same, over the version that was saved somewhere else. That can be another kind of post by now. */
  function replaceNewer() {
    const { problem } = work!;
    const erased = problem?.kind === "changed" ? replaces(work!.content, savedOf(problem.theirs)) : null;
    if (erased) setReplacing({ detail: erased, newer: true });
    else void replaceTheirs(work!.id, bands);
  }

  /** Puts other work on screen. What was there is kept. */
  function show(next: string) {
    setId(next);
    setBack(null);
    void checkWork(next);
  }

  function discard(target: Work) {
    setDiscarding(null);
    discardWork(target.id);
    if (target.id === work!.id) setAgain((n) => n + 1);
  }

  async function copyAndOpen() {
    const out = isThread ? parts.map((p) => p.text).filter(Boolean).join("\n\n---\n\n") : scored;
    try { await navigator.clipboard.writeText(out); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { /* denied */ }
    const first = isThread ? parts[0]?.text ?? "" : scored;
    window.open(`https://x.com/intent/tweet?text=${encodeURIComponent(first)}`, "_blank", "noreferrer");
  }

  const savedIdeas = ideas.filter((i) => i.saved);
  const tplPerPage = 3;
  const tplShown = templates.slice(tplPage * tplPerPage, tplPage * tplPerPage + tplPerPage);
  const population: XPopulation = score?.reach.population ?? ((owner?.followers ?? 0) >= 25_000 ? "analysis" : "sub25k");

  const previewText =
    mode === "thread" ? parts[0]?.text || "Your first post appears here."
      : mode === "video" ? video.hook || "Your hook appears here."
      : text || "Your post appears here.";

  const author = {
    name: owner?.displayName ?? profile.name,
    handle: profile.handle,
    avatarUrl: owner?.avatarUrl ?? null,
    verified: owner?.isVerified ?? false,
  };
  const imageDefaults = {
    aspect: settings.imageAspect,
    quality: settings.imageQuality,
    model: settings.imageModel,
    provider: settings.imageProvider,
  };

  const copyButton = (key: string, value: string, label: string, disabled: boolean) => (
    <Button size="sm" onClick={() => void copyBox(key, value)} disabled={disabled}>
      {copiedBox === key ? <Check aria-hidden /> : <Copy aria-hidden />}
      {copiedBox === key ? "Copied" : label}
    </Button>
  );

  const editor = (
    <Card as="section" aria-label="Draft" className="flex flex-col gap-3">
      <Field label="Working title (only you see this)">
        <input value={title} onChange={(e) => edit((c) => ({ ...c, title: e.target.value }))} placeholder="Untitled" className={inputClass} />
      </Field>

      {mode === "post" && (
        <>
          <Field label="Post">
            <textarea
              value={text}
              onChange={(e) => edit((c) => withText(c, post.id, e.target.value))}
              rows={10}
              placeholder="Write your post…"
              className={`${inputClass} text-[13px] leading-5`}
            />
          </Field>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-x-4">
              <Count text={scored} />
              <span className="text-ink2">{text.includes("\n") ? "Multi-line" : "Single line"}</span>
            </div>
            {copyButton("post", text, "Copy", !text.trim())}
          </div>
        </>
      )}

      {mode === "thread" && (
        <>
          <ol className="flex flex-col gap-4">
            {parts.map((p, i) => (
              <li key={p.id} className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                  <div className="flex flex-wrap items-center gap-x-2.5 text-[11px]">
                    <span className="text-xs font-medium">
                      Post {i + 1} of {parts.length}
                    </span>
                    <Count text={p.text} />
                  </div>
                  <div className="flex items-center gap-0.5">
                    <IconButton label={copiedBox === p.id ? "Copied" : "Copy this post"} onClick={() => void copyBox(p.id, p.text)}>
                      {copiedBox === p.id ? <Check aria-hidden /> : <Copy aria-hidden />}
                    </IconButton>
                    {offerImages && (
                      <button
                        type="button"
                        onClick={() => setImageOpen((v) => ({ ...v, [p.id]: !v[p.id] }))}
                        aria-expanded={!!imageOpen[p.id]}
                        title={imageOpen[p.id] ? "Hide image options" : "Add an image to this post"}
                        className="rn-chip"
                      >
                        <ImageIcon aria-hidden /> {making(p.id) ? "Making an image" : p.images.length > 1 ? `${p.images.length} images added` : p.images.length ? "Image added" : "Image"}
                      </button>
                    )}
                    <IconButton
                      label={`Remove post ${i + 1}`}
                      onClick={() => edit((c) => ({ ...c, parts: c.parts.filter((x) => x.id !== p.id) }))}
                    >
                      <XIcon aria-hidden />
                    </IconButton>
                  </div>
                </div>
                <textarea
                  value={p.text}
                  onChange={(e) => edit((c) => withText(c, p.id, e.target.value))}
                  rows={3}
                  aria-label={`Post ${i + 1} of ${parts.length}`}
                  placeholder={i === 0 ? "The first post has to earn the tap…" : "Next post…"}
                  className={`${inputClass} field-sizing-content min-h-[76px] text-[13px] leading-5`}
                />
                {offerImages && imageOpen[p.id] && (
                  <ImageBox
                    compact
                    property={property}
                    // The image illustrates THIS post, so it is generated from this post's
                    // text rather than the whole thread.
                    text={p.text}
                    models={models}
                    value={p.images[0] ?? null}
                    more={p.images.length - 1}
                    onStart={awaiting}
                    onChange={(url) => landPicture(work.id, p.id, url)}
                    {...made(p.id)}
                    defaults={imageDefaults}
                  />
                )}
                {!(offerImages && imageOpen[p.id]) && p.images.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {p.images.map((url, n) => (
                      <PostPicture
                        key={`${n}:${url}`}
                        url={url}
                        alt={p.images.length > 1 ? `Picture ${n + 1} for post ${i + 1}` : `The picture for post ${i + 1}`}
                        className="block max-h-28 w-auto max-w-full self-start rounded-md border border-line"
                      />
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ol>
          <div>
            <Button onClick={() => edit((c) => ({ ...c, parts: [...c.parts, newPart()] }))}>
              <Plus aria-hidden /> Add post
            </Button>
          </div>
        </>
      )}

      {mode === "video" && (
        <>
          <Field label={videoMode === "showcase" ? "Opening on-screen line" : "Hook \u2014 first two seconds"}>
            <textarea
              value={video.hook}
              onChange={(e) => edit((c) => ({ ...c, video: { ...c.video, hook: e.target.value } }))}
              rows={2}
              className={`${inputClass} text-[13px] leading-5`}
            />
          </Field>
          <Field label={videoMode === "showcase" ? "On-screen text, beat by beat" : "What you say"}>
            <textarea
              value={video.script}
              onChange={(e) => edit((c) => ({ ...c, video: { ...c.video, script: e.target.value } }))}
              rows={9}
              className={`${inputClass} text-[13px] leading-5`}
            />
          </Field>
          <Field label={videoMode === "showcase" ? "Shot list" : "What is on screen"}>
            <textarea
              value={video.showcase}
              onChange={(e) => edit((c) => ({ ...c, video: { ...c.video, showcase: e.target.value } }))}
              rows={3}
              className={`${inputClass} text-[13px] leading-5`}
            />
          </Field>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] text-ink2">No image is generated here. The video is the asset.</p>
            {copyButton("video", `${video.hook}\n\n${video.script}\n\n---\n${video.showcase}`, "Copy script", !video.hook.trim() && !video.script.trim())}
          </div>
        </>
      )}
    </Card>
  );

  return (
    <>
      <PageTools views={VIEWS} view={view} onView={setView} ask={`Help me write an X post for @${profile.handle}.`} />
      <XShell
        profile={profile}
        owner={owner}
        flush
        title="Composer"
        subtitle="Write it, see it as X will render it, and score it before you post."
        actions={
          <>
            {unsaved && !work.saving && (
              <span role="status" className="text-xs">
                <StatusMark tone="mid">Unsaved changes</StatusMark>
              </span>
            )}
            <Button onClick={save} disabled={work.saving || !canSave(work.content)}>
              {work.saving ? <Spinner /> : <Save aria-hidden />} Save
            </Button>
            <Button variant="primary" onClick={() => void copyAndOpen()} disabled={!scored.trim()}>
              {copied ? <Check aria-hidden /> : <ExternalLink aria-hidden />}
              {copied ? "Copied" : "Copy & open X"}
            </Button>
          </>
        }
      >
        <div className="!shrink-0 px-4 pb-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Segmented label="Kind of post" options={MODES} value={mode} onChange={(next) => edit((c) => inMode(c, next))} />
            <label className="flex items-center gap-1.5 text-ink2">
              <Clock className="size-3.5" aria-hidden /> Plan for
              <input
                type="datetime-local"
                value={work.content.plan.field}
                onChange={(e) => planWork(work.id, e.target.value)}
                className={`${inputClass} !w-auto`}
              />
            </label>
          </div>
          <div className="flex flex-col gap-2 not-empty:mt-3">
            {work.problem && (
              <div className="flex flex-col gap-2">
                <Notice tone="bad">{work.problem.reason}</Notice>
                {newer && (
                  <Notice>
                    {newer.iso
                      ? `Its planned time was changed too. Replacing it keeps the newer time, ${new Date(newer.iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.`
                      : "It's no longer planned. Replacing it keeps it that way."}
                  </Notice>
                )}
                {work.problem.kind !== "failed" && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" onClick={() => void saveAsNewDraft(work.id, bands)} disabled={work.saving || !canSave(work.content)}>Save mine as a new draft</Button>
                    {work.problem.kind === "changed" && (
                      <Button size="sm" onClick={replaceNewer} disabled={work.saving || !canSave(work.content)}>Replace the saved one with mine</Button>
                    )}
                    <Button size="sm" onClick={() => setDiscarding(work)} disabled={work.saving}>Discard mine</Button>
                  </div>
                )}
              </div>
            )}
            {unsaved && !work.copied && <Notice tone="bad">Your changes can&apos;t be kept in this browser. Save them before you close or reload this page.</Notice>}
            {back === work.id && unsaved && !work.problem && (
              <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-line2 bg-raise px-3 py-2 leading-[18px]">
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  Your unsaved changes{work.saved ? ` to #${work.saved.seq}` : ""} are back, from {timeAgo(new Date(work.changedAt).toISOString())}.
                </span>
                <span className="flex flex-wrap gap-1.5">
                  {!work.saved && <Button size="sm" onClick={() => show(startWork(property, "", blank(mode)))}>Start a new one</Button>}
                  <Button size="sm" onClick={() => setDiscarding(work)}>Discard them</Button>
                </span>
              </div>
            )}
            {others.length > 0 && (
              <section aria-label="Other unsaved work" className="rounded-lg border border-line2 bg-panel px-3 py-2">
                <h2 className="font-semibold">{others.length === 1 ? "You also have unsaved work" : `You also have ${others.length} pieces of unsaved work`}</h2>
                <ul className="max-h-24 overflow-y-auto">
                  {others.map((w) => (
                    <li key={w.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1">
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                        {w.saved && <span className="text-ink3">#{w.saved.seq} </span>}
                        {nameOf(w.content)}{" "}
                        <span className="text-[11px] text-ink2">
                          {KIND_WORDS[w.content.mode]}, {w.saving ? "saving" : timeAgo(new Date(w.changedAt).toISOString())}
                        </span>
                        {/* A save that didn't work must never go unsaid, even once something else is open. */}
                        {w.problem && !w.saving && <span role="alert" className="block">{`“${nameOf(w.content)}”, which you had open before, isn't saved. ${w.problem.reason.replace(/^Not saved\. /, "")}`}</span>}
                      </span>
                      <span className="flex gap-1.5">
                        <Button size="sm" aria-label={`Open ${nameOf(w.content)}`} onClick={() => show(w.id)}>Open</Button>
                        <Button size="sm" aria-label={`Discard ${nameOf(w.content)}`} onClick={() => setDiscarding(w)} disabled={w.saving}>Discard</Button>
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <PaidWork work={paid} jobs={elsewhere} />
            {offered.length > 0 && (
              <section aria-label="Pictures that are ready" className="flex flex-col gap-2 rounded-lg border border-line2 bg-panel px-3 py-2">
                <h2 className="font-semibold">{offered.length === 1 ? "A picture is ready" : `${offered.length} pictures are ready`}</h2>
                <p className="text-ink2">Their posts have changed or aren&apos;t here any more, so nothing was replaced. They&apos;re in Media too.</p>
                {offerProblem && <Notice tone="bad">{offerProblem}</Notice>}
                <ul className="flex flex-wrap gap-3">
                  {offered.map((o, n) => (
                    <li key={o.id} className="flex flex-col gap-1.5">
                      <PostPicture url={o.url} alt={`Picture ${n + 1} that's ready`} className="block max-h-28 w-auto max-w-full self-start rounded-md border border-line" />
                      <span className="flex gap-1.5">
                        {mode !== "video" && (
                          <Button size="sm" onClick={() => void acceptOffer(o, work.id)}>{mode === "thread" ? "Use on post 1" : "Use on this post"}</Button>
                        )}
                        <Button size="sm" aria-label={`Dismiss picture ${n + 1}`} onClick={() => void dropOffer(o)}>Dismiss</Button>
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {savedNote?.property === property && <Notice>{savedNote.text}</Notice>}
            {work.note && <Notice>{work.note}</Notice>}
          </div>
        </div>

        {/* One row for both views, so switching doesn't clear what's typed into the source rail. In a small
            window, the Score view is one column that scrolls, so its table has the full width. Never
            `overflow-x-auto` around that table: StickyTableHeaders would clip the whole row. */}
        <div className={`flex min-h-0 flex-1 gap-3 px-3.5 ${view === "score" ? "overflow-auto max-[1100px]:flex-col" : "overflow-x-auto"}`}>
          <Column label="Where the material comes from" className={view === "write" ? "min-w-[184px] flex-[0_1_256px]" : "!hidden"}>
            <SourceRail
              property={property}
              mode={mode}
              parts={partCount}
              onParts={setPartCount}
              videoMode={videoMode}
              onVideoMode={(next) => edit((c) => ({ ...c, video: { ...c.video, mode: next } }))}
              webSearchDefault={settings.indexing?.webSearch ?? true}
              onStart={awaiting}
              onEnd={paid.check}
              place={writingPlace(asking)}
              writing={writing}
              reading={reading}
              onResult={(r) =>
                landResult({
                  property, asked: asking, job: r.paid?.id, still: onScreen.current, onScreen: onScreen.current, next: (c) => withResult(c, r, mode),
                  note: [r.materialLabel ? `Written from ${r.materialLabel}.` : "", reused(r.paid) ?? ""].filter(Boolean).join(" ") || null,
                })
              }
              indexHref={profileHref(handle, "index")}
            />
          </Column>

          <Column label="Editor and score" className={view === "write" ? "min-w-[264px] flex-[1_1_0]" : "min-w-[300px] flex-[1_1_320px] max-[1100px]:flex-none max-[1100px]:!overflow-visible max-[1100px]:!pb-0"}>
            {view === "score" && <ScoreStrips study={study} population={population} score={score} />}
            {editor}
            {score && (view === "score" ? <ScoreNote reach={score.reach} /> : <ScorePanel reach={score.reach} saves={score.saves} />)}
          </Column>

          {view === "score" && (
            <Column label="Measured features" className="min-w-[400px] flex-[2_1_560px] max-[1100px]:flex-none max-[1100px]:!overflow-visible">
              <FeatureTable study={study} population={population} score={score} />
            </Column>
          )}

          <Column label="Preview, image, templates and ideas" className={view === "write" ? "min-w-[248px] flex-[0_1_372px]" : "!hidden"}>
            <Card as="section" padded={false} aria-label="Preview" className="p-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h3 className="font-semibold">Preview</h3>
                <span className="text-[11px] text-ink3">Counts are samples</span>
              </div>
              <XPostPreview
                author={author}
                draft
                text={previewText}
                images={(mode === "thread" ? parts[0]?.images ?? [] : mode === "post" ? post.images : []).slice(0, 4).map((url) => ({ url }))}
                connectedBelow={mode === "thread" && parts.length > 1}
                stats={{ replies: 12, reposts: 48, likes: 312, views: 18400 }}
              />
              {mode === "thread" && parts[1] && (parts[1].text || parts[1].images.length > 0) && (
                <XPostPreview
                  author={author}
                  draft
                  text={parts[1].text}
                  images={parts[1].images.slice(0, 4).map((url) => ({ url }))}
                  stats={{}}
                />
              )}
            </Card>

            {mode === "post" && offerImages && (
              <ImageBox
                key={post.id}
                property={property}
                text={text}
                models={models}
                value={post.images[0] ?? null}
                more={post.images.length - 1}
                onStart={awaiting}
                onChange={(url) => landPicture(work.id, post.id, url)}
                {...made(post.id)}
                defaults={imageDefaults}
              />
            )}

            {/* Templates carousel */}
            <Card as="section" padded={false} aria-label="Templates">
              <CardHead title="Templates">
                <div className="flex items-center gap-1">
                  {templates.length > 0 && (
                    <span className="text-[11px] text-ink2 tabular-nums">
                      {tplPage * tplPerPage + 1} to {Math.min(templates.length, (tplPage + 1) * tplPerPage)} of {templates.length}
                    </span>
                  )}
                  <IconButton label="Previous templates" onClick={() => setTplPage((p) => Math.max(0, p - 1))} disabled={tplPage === 0}>
                    <ChevronLeft aria-hidden />
                  </IconButton>
                  <IconButton
                    label="More templates"
                    onClick={() => setTplPage((p) => ((p + 1) * tplPerPage >= templates.length ? p : p + 1))}
                    disabled={(tplPage + 1) * tplPerPage >= templates.length}
                  >
                    <ChevronRight aria-hidden />
                  </IconButton>
                </div>
              </CardHead>
              <ul className="divide-y divide-line">
                {tplShown.map((t) => (
                  <li key={t.id}>
                    <button
                      type="button"
                      onClick={() => edit((c) => withTemplate(c, t))}
                      className={`flex w-full cursor-pointer flex-col gap-0.5 px-4 py-2.5 text-left hover:bg-raise focus-visible:-outline-offset-2 ${FOCUS}`}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
                          <span className="text-ink3">#{t.seq}</span> {t.name}
                        </span>
                        <span className="rn-tag" title={t.significant ? "FDR-backed" : "directional"}>{t.significant ? "FDR" : "dir."}</span>
                      </span>
                      <span className="line-clamp-2 text-[11px] leading-4 text-ink2">{t.description}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </Card>

            {/* Saved ideas, then the rest */}
            <Card as="section" padded={false} aria-label="Ideas">
              <CardHead title={savedIdeas.length ? "Saved ideas" : "Ideas"} />
              <ul className="divide-y divide-line">
                {(savedIdeas.length ? savedIdeas : ideas).slice(0, 6).map((i) => {
                  // Ideas are written from what was live at the time, so age is load-bearing.
                  const stale = isStale(i.createdAt, Date.now());
                  return (
                    <li key={i.id}>
                      <button
                        type="button"
                        onClick={() => edit((c) => withIdea(c, i))}
                        className={`flex w-full cursor-pointer flex-col gap-0.5 px-4 py-2.5 text-left hover:bg-raise focus-visible:-outline-offset-2 ${FOCUS}`}
                      >
                        <span className="flex items-start justify-between gap-2">
                          <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
                            <span className="text-ink3">#{i.seq}</span> {i.title}
                          </span>
                          <StatusMark tone={stale ? "mid" : "ok"} className="shrink-0 text-[11px]">{timeAgo(i.createdAt)}</StatusMark>
                        </span>
                        {stale && (
                          <span className="text-[11px] leading-4 text-ink2">
                            Over a day old — the trend behind it may have moved.
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {ideas.length === 0 && (
                <div className="flex flex-col items-center gap-2 px-4 py-6">
                  <p className="font-semibold">No ideas yet</p>
                  {/* Opens the Ideas page. Nothing is generated until its own button is pressed. */}
                  <Link href={profileHref(handle, "ideas")} className="rn-btn rn-btn-sm">Generate some</Link>
                </div>
              )}
            </Card>
          </Column>
        </div>
      </XShell>

      {replacing && (
        <ConfirmDialog
          title={`Save it as a ${KIND_WORDS[mode]}?`}
          detail={replacing.detail}
          confirmLabel={`Save as a ${KIND_WORDS[mode]}`}
          onCancel={() => setReplacing(null)}
          onConfirm={() => {
            setReplacing(null);
            void (replacing.newer ? replaceTheirs : saveWork)(work.id, bands);
          }}
        />
      )}
      {discarding && (
        <ConfirmDialog
          title="Discard these unsaved changes?"
          detail={
            discarding.saved && discarding.problem?.kind !== "gone"
              ? `#${discarding.saved.seq} stays as it's saved. What you changed since then is gone for good.`
              : `“${nameOf(discarding.content)}” isn't saved anywhere else, so it's gone for good.`
          }
          confirmLabel="Discard changes"
          onCancel={() => setDiscarding(null)}
          onConfirm={() => discard(discarding)}
        />
      )}
    </>
  );
}
