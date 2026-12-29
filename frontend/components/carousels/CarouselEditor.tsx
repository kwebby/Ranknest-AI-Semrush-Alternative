"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleStop,
  Download,
  ImagePlus,
  LoaderCircle,
  Package,
  RotateCw,
  Sparkles,
  Trash2,
  Upload,
  WandSparkles,
  X,
} from "lucide-react";
import { useNarrow } from "@/components/dashboard/useNarrow";
import { useViewParam } from "@/components/dashboard/useViewParam";
import { Frame } from "@/components/v2/Frame";
import { PageTools } from "@/components/v2/PageTools";
import { StatusMark } from "@/components/v2/StatusMark";
import { isOutdated } from "@/lib/carousels/made-from";
import { docStyle } from "@/lib/carousels/preset-style";
import { builtInTemplate } from "@/lib/carousels/templates";
import type { EditorDoc, EditorSlide } from "@/lib/carousels/useCarousels";
import type { CarouselConflicts } from "./live";
import { ColorControl } from "./ColorControl";
import { CanvasView, EDITOR_VIEWS, EDITOR_VIEW_LIST, RATIO, ROLE_LABEL, ScriptView, SwipeView, slideName, slideState } from "./EditorViews";
import { LinkedInPdfButton } from "./LinkedInPdfButton";
import { SecondCharge, usePainting, useWaitingImages } from "./PaidImages";
import { answerQuestion, changeKept, dismissInfo } from "./painting";
import { CAROUSEL_LINKS, DOTS, DetailSection, FOCUS, Notice, Picture, ToolLinks, frame, ownPicture, plural } from "./parts";
import { SlideFrame } from "./SlideFrame";
import { downloadZip } from "./zip";

/**
 * One carousel: its slides, the chosen slide at full size, and a panel for its text, an optional photo
 * and the exact gpt-image-2 prompt. The other views (EditorViews) show the same slides and share the panel.
 *
 * Only the Generate buttons paint. Opening the editor, changing the view and picking a slide never do.
 * Painting goes on when the editor closes, and is the same when it opens again (painting.ts). Anything
 * that waits for an answer finds its slide by id when it comes, because slides can move meanwhile.
 *
 * "Image has older text" compares the slide with the exact text its image was made from, which is saved
 * with the image (lib/carousels/made-from). It never makes a new one by itself.
 *
 * "Edits not applied" compares the prompt with the text it was written from. A prompt is never rewritten
 * by itself, so after a headline is edited, the old prompt still says the old headline until the prompt
 * is regenerated.
 *
 * In a small window, the panel is a column beside the slide. Frame's own panel would go below it, and
 * together with the toolbar, that would leave the slide no room.
 */

/** What a prompt says to point at the slide's attached photo. */
const ATTACHED_TOKEN = "[attached image]";

export function CarouselEditor({
  doc,
  genIdx,
  genAll,
  stopping = false,
  elsewhere = [],
  notes = [],
  onDismissNotes,
  onUpdateSlide,
  onPatchDoc,
  onGenerateOne,
  onGenerateAll,
  onStop,
  onFlushSave,
  conflicts,
  onResolveConflicts,
}: {
  doc: EditorDoc;
  genIdx: number | null;
  genAll: boolean;
  /** Stop was pressed, and the image being made is finishing. */
  stopping?: boolean;
  /** Slides being painted by another window or AI chat, by id. */
  elsewhere?: readonly string[];
  /** What went wrong with painting that isn't about a slide that's still here. */
  notes?: readonly string[];
  onDismissNotes?: () => void;
  onUpdateSlide: (index: number, patch: Partial<EditorSlide>) => void;
  onPatchDoc: (patch: Partial<EditorDoc>) => void;
  onGenerateOne: (index: number, opts?: { prompt?: string }) => void;
  onGenerateAll: (force: boolean) => void;
  onStop: () => void;
  /** Saves the editor now, true when it landed: the LinkedIn PDF is printed from the stored carousel. */
  onFlushSave?: () => Promise<boolean>;
  /** What AI chat changed that the user was editing too (components/carousels/live.ts). */
  conflicts?: CarouselConflicts | null;
  /** "saved": show AI chat's version of it; "mine": keep the user's and save it. */
  onResolveConflicts?: (choice: "saved" | "mine") => void;
}) {
  const [active, setActive] = useState(0);
  const [promptOpen, setPromptOpen] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [rewriting, setRewriting] = useState(false);
  const [zip, setZip] = useState<{ busy: boolean; note: string }>({ busy: false, note: "" });
  const [view, setView] = useViewParam(EDITOR_VIEWS, "editor");
  const narrow = useNarrow();
  const refInput = useRef<HTMLInputElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const slidesRef = useRef(doc.slides);
  slidesRef.current = doc.slides;

  const style = docStyle(doc);
  const preset = builtInTemplate(doc.presetId);
  // AI chat may have removed slides after this one was picked.
  const at = Math.min(active, doc.slides.length - 1);
  const slide = doc.slides[at];
  const painted = doc.slides.filter((s) => ownPicture(s.imageUrl)).length;
  const src = ownPicture(slide.imageUrl);
  const photo = ownPicture(slide.refImage);
  const brandColors = doc.brand.colors ?? [];
  const styleName = preset?.name ?? "Custom";

  /** Changes a slide wherever it is by now. If it's gone, there's nothing to change. */
  function updateById(id: string, patch: Partial<EditorSlide>) {
    const index = slidesRef.current.findIndex((s) => s.id === id);
    if (index >= 0) onUpdateSlide(index, patch);
  }

  async function attach(file: File) {
    const { id } = slide;
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const json = (await fetch("/api/carousels/upload", { method: "POST", body: form }).then((r) =>
        r.json(),
      )) as { url?: string } | null;
      if (json?.url) updateById(id, { refImage: json.url });
    } finally {
      setUploading(false);
    }
  }

  async function rewritePrompt() {
    const { id } = slide;
    setRewriting(true);
    try {
      // A slide that was just added has to be saved before a prompt can be written for it.
      await onFlushSave?.();
      const json = (await fetch("/api/carousels/prompt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: doc.id,
          slideIndex: at,
          slideId: id,
          headline: slide.headline,
          body: slide.body,
          visual: slide.visual,
          hasImage: !!slide.refImage,
        }),
      }).then((r) => r.json())) as { prompt?: string } | null;
      if (json?.prompt) updateById(id, { imagePrompt: json.prompt });
    } catch {
    } finally {
      setRewriting(false);
    }
  }

  const prompt = slide.imagePrompt ?? "";

  /** True when the prompt no longer reflects the copy or the attached-photo state. */
  const promptStale = useMemo(() => {
    if (!prompt.trim()) return false;
    if (
      [slide.headline, slide.body, slide.visual]
        .map((t) => t.trim())
        .filter(Boolean)
        .some((t) => !prompt.includes(t))
    )
      return true;
    const mentionsPhoto = /reference photo|\[attached[ _-]?image\]/i.test(prompt);
    return !!(
      (slide.refImage && !mentionsPhoto) ||
      (!slide.refImage && /\[attached[ _-]?image\]/i.test(prompt))
    );
  }, [prompt, slide.headline, slide.body, slide.visual, slide.refImage]);

  const busy = genAll || genIdx !== null;
  const { info, question, waiting } = usePainting(doc.id);
  const paidImages = useWaitingImages({
    items: waiting.map((w) => {
      const n = doc.slides.findIndex((s) => s.id === w.slide) + 1;
      return { ...w, where: n ? `Slide ${n}` : undefined };
    }),
    onSave: (token, replace) => changeKept(doc.id, token, "save", replace),
    onDelete: (token) => changeKept(doc.id, token, "delete"),
  });

  // Slide numbers as the rail shows them, for the conflict notice.
  const conflictWhere = conflicts
    ? [
        ...conflicts.slides
          .map((id) => doc.slides.findIndex((s) => s.id === id))
          .filter((i) => i >= 0)
          .sort((a, b) => a - b)
          .map((i) => `slide ${i + 1}`),
        ...(conflicts.fields.length ? ["its settings"] : []),
        ...(conflicts.structure ? ["the slide order"] : []),
      ]
    : [];

  function addSlide() {
    // New points go just before the CTA, which is always the last slide.
    const at = Math.max(1, doc.slides.length - 1);
    const next: EditorSlide = {
      id: `${Date.now()}-${Math.round(7 * at)}`,
      index: at,
      role: "body",
      headline: "New point",
      body: "",
      visual: "clean bold typographic layout",
      imagePrompt: "",
      imageUrl: null,
      status: "draft",
    };
    onPatchDoc({
      slides: [...doc.slides.slice(0, at), next, ...doc.slides.slice(at)].map((s, i) => ({
        ...s,
        index: i,
      })),
    });
    setActive(at);
  }

  function removeSlide() {
    if (doc.slides.length <= 3) return;
    onPatchDoc({
      slides: doc.slides
        .filter((_, i) => i !== at)
        .map((s, i) => ({
          ...s,
          index: i,
          role: i === 0 ? "hook" : i === doc.slides.length - 2 ? "cta" : s.role,
        })),
    });
    setActive(Math.max(0, at - 1));
  }

  /** Insert the attached-image token at the caret (or append if the box isn't focused). */
  function insertAttachedToken() {
    const el = promptRef.current;
    const current = slide.imagePrompt ?? "";
    if (!el) {
      onUpdateSlide(at, {
        imagePrompt: current ? `${current} ${ATTACHED_TOKEN}` : ATTACHED_TOKEN,
      });
      return;
    }
    const start = el.selectionStart ?? current.length;
    const end = el.selectionEnd ?? current.length;
    onUpdateSlide(at, {
      imagePrompt: current.slice(0, start) + ATTACHED_TOKEN + current.slice(end),
    });
    requestAnimationFrame(() => {
      el.focus();
      const caret = start + ATTACHED_TOKEN.length;
      el.setSelectionRange(caret, caret);
    });
  }

  async function exportZip() {
    if (zip.busy || !painted) return;
    setZip({ busy: true, note: "" });
    const count = await downloadZip(doc);
    setZip({ busy: false, note: count ? `Exported ${plural(count, "image")} as a ZIP.` : "None of the images could be read, so there's nothing to export." });
  }

  const isPainting = (s: EditorSlide, i: number) => genIdx === i || elsewhere.includes(s.id);
  const painting = isPainting(slide, at);
  const state = slideState(slide, painting);
  const oldText = !!src && !painting && isOutdated(slide);
  const noKey = slide.error === "openai_key_missing";
  const paintLabel = src ? "Regenerate" : "Generate image";
  const png = `slide-${String(at + 1).padStart(2, "0")}.png`;
  const viewProps = { doc, style, active: at, isPainting, onPick: setActive, onAdd: addSlide, busy };

  const trouble = slide.status === "error" && !painting && (
    <p className="text-center">
      <StatusMark tone="bad" wrap className="text-left">
        {noKey ? "No OpenAI API key. Add one, then try again." : slide.error || "Generation failed."}
      </StatusMark>{" "}
      {noKey && (
        <Link href="/settings/keys" className={`rounded-sm font-medium text-acc-ink hover:underline ${FOCUS}`}>
          Open API keys &amp; models
        </Link>
      )}
    </p>
  );

  const older = oldText && (
    <p className="mx-auto max-w-md shrink-0 text-center text-[11px] leading-4 text-ink2">
      This image was made from older text, so it doesn&apos;t show what the slide says now. <span className="font-medium text-ink">Regenerate</span> makes a new one, which costs an image.
    </p>
  );

  const paintButton = (full = false) => (
    <button type="button" onClick={() => onGenerateOne(at)} disabled={busy || painting} className={`rn-btn rn-btn-pri ${full ? "w-full" : ""}`}>
      {src ? <RotateCw aria-hidden /> : <WandSparkles aria-hidden />} {paintLabel}
    </button>
  );
  const pngLink = (full = false) =>
    src && (
      <a href={src} download={png} aria-label={`Download slide ${at + 1} as a PNG`} className={`rn-btn ${full ? "w-full" : ""}`}>
        <Download aria-hidden /> PNG
      </a>
    );

  const panel = (
    <>
      <DetailSection>
        <div className="flex min-h-7 items-center justify-between gap-2">
          <p className="text-[11px] text-ink2">{`${ROLE_LABEL[slide.role]} · ${at + 1}/${doc.slides.length}`}</p>
          {slide.role === "body" && (
            <button
              type="button"
              onClick={removeSlide}
              disabled={busy || painting || doc.slides.length <= 3}
              title={doc.slides.length <= 3 ? "A carousel needs at least 3 slides" : "Remove this slide"}
              className="rn-btn rn-btn-quiet rn-btn-sm -mr-2"
            >
              <Trash2 aria-hidden /> Remove
            </button>
          )}
        </div>
        <label className="rn-label">
          {slide.role === "hook" ? "Headline (3–4 words)" : "Headline"}
          <textarea value={slide.headline} onChange={(e) => onUpdateSlide(at, { headline: e.target.value })} rows={2} className="rn-in resize-y" />
        </label>
        <label className="rn-label">
          Body
          <textarea value={slide.body} onChange={(e) => onUpdateSlide(at, { body: e.target.value })} rows={3} placeholder="Supporting copy…" className="rn-in resize-y" />
        </label>
        <label className="rn-label">
          Visual direction
          <input value={slide.visual} onChange={(e) => onUpdateSlide(at, { visual: e.target.value })} placeholder="e.g. huge red number 1" className="rn-in" />
        </label>
      </DetailSection>

      <DetailSection title="Attach image">
        <input
          ref={refInput}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void attach(f);
            e.target.value = "";
          }}
        />
        {slide.refImage ? (
          <div className="flex items-center gap-2">
            <Picture src={photo} alt="The attached image" className="size-12 shrink-0 rounded border border-line2 object-cover" eager />
            <button type="button" onClick={() => refInput.current?.click()} disabled={uploading} className="rn-btn rn-btn-sm">
              {uploading ? "Uploading…" : "Replace"}
            </button>
            <button type="button" onClick={() => onUpdateSlide(at, { refImage: null })} disabled={uploading} className="rn-btn rn-btn-quiet rn-btn-sm">
              <X aria-hidden /> Remove
            </button>
          </div>
        ) : (
          <button type="button" onClick={() => refInput.current?.click()} disabled={uploading} className="rn-btn h-auto min-h-8 w-full py-1.5 whitespace-normal">
            {uploading ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Upload aria-hidden />}
            {uploading ? "Uploading…" : "Attach an image (product, screenshot, photo)"}
          </button>
        )}
        <p className="text-[11px] leading-4 text-ink2">
          {slide.refImage
            ? "gpt-image-2 builds this slide around your image — regenerate to apply."
            : "Optional: a photo to feature in this slide's generated image."}
        </p>
      </DetailSection>

      {view !== "editor" && (
        <DetailSection title="Image">
          <StatusMark tone={state.tone}>{state.word}</StatusMark>
          {trouble || older}
          {paintButton(true)}
          {pngLink(true)}
        </DetailSection>
      )}

      <DetailSection>
        <button
          type="button"
          aria-expanded={promptOpen}
          onClick={() => setPromptOpen((o) => !o)}
          className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-sm text-left font-semibold text-ink hover:text-acc-ink ${FOCUS}`}
        >
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            Refine image prompt
            {promptStale && <span className="rn-tag font-normal">Edits not applied</span>}
          </span>
          {promptOpen ? <ChevronUp aria-hidden className="size-3.5 shrink-0" /> : <ChevronDown aria-hidden className="size-3.5 shrink-0" />}
        </button>

        {promptOpen && (
          <>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => void rewritePrompt()}
                disabled={rewriting}
                title="Rebuild this prompt from the headline, body, visual direction and attached image above"
                className={`rn-btn rn-btn-sm ${promptStale ? "border-acc bg-tint" : ""}`}
              >
                {rewriting ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <RotateCw aria-hidden />}
                {rewriting ? "Rewriting…" : "Regenerate prompt"}
              </button>
              <button
                type="button"
                onClick={insertAttachedToken}
                title={slide.refImage ? "Reference your attached photo inside the prompt" : "Attach an image above first"}
                className="rn-btn rn-btn-sm"
              >
                <ImagePlus aria-hidden /> [attached image]
              </button>
            </div>
            <label className="rn-label">
              Image prompt
              <textarea
                ref={promptRef}
                value={slide.imagePrompt}
                onChange={(e) => onUpdateSlide(at, { imagePrompt: e.target.value })}
                rows={9}
                placeholder="Describe exactly how this slide should look…"
                className="rn-in resize-y font-mono text-[11px]"
              />
            </label>
            <button type="button" onClick={() => onGenerateOne(at, { prompt: slide.imagePrompt })} disabled={busy || painting || !slide.imagePrompt.trim()} className="rn-btn w-full">
              <WandSparkles aria-hidden /> Generate with this exact prompt
            </button>
            <p className="text-[11px] leading-4 text-ink2">
              Write <span className="font-mono text-ink">[attached image]</span> anywhere to use the photo you attached above.{" "}
              <span className="font-medium text-ink">Regenerate prompt</span> rewrites this from your headline, body and image; plain{" "}
              <span className="font-medium text-ink">Generate</span> does the same automatically.
            </p>
          </>
        )}
      </DetailSection>
    </>
  );

  return (
    <>
      <PageTools
        views={EDITOR_VIEW_LIST}
        view={view}
        onView={setView}
        onExport={painted ? () => void exportZip() : undefined}
        exportLabel="Export ZIP"
        exporting={zip.busy}
        ask={`How can I make the carousel “${doc.title || "Untitled carousel"}” stronger, slide by slide?`}
      />
      <Frame
        flush
        title={doc.title || "Untitled carousel"}
        meta={
          <span className="tabular-nums">
            {styleName} · {doc.ratio} · {painted}/{doc.slides.length} images
          </span>
        }
        tabs={<ToolLinks label="Carousels pages" links={CAROUSEL_LINKS} />}
        inspector={narrow ? null : panel}
        inspectorLabel="Slide"
      >
        <div className="flex min-h-0 flex-1 flex-col gap-2.5 px-4 pb-(--tools-room) text-xs">
          {/* Over the panes below, so the colours menu and the PDF's links are never behind them. */}
          <div className="relative z-20 flex shrink-0 flex-wrap items-center gap-2">
            <Link href="/ai/carousels" className="rn-btn rn-btn-quiet max-[1060px]:px-2">
              <ArrowLeft aria-hidden /> New
            </Link>
            <label className="flex min-w-36 flex-1 items-center gap-2 text-ink2">
              <span className="max-[1060px]:sr-only">Title</span>
              <input value={doc.title} onChange={(e) => onPatchDoc({ title: e.target.value })} className="rn-in font-medium" />
            </label>

            <ColorControl doc={doc} onChange={(brand) => onPatchDoc({ brand })} />

            {genAll ? (
              <button type="button" onClick={onStop} disabled={stopping} title={stopping ? "The image being made will finish first" : undefined} className="rn-btn">
                <CircleStop aria-hidden /> {stopping ? "Stopping…" : "Stop"}
              </button>
            ) : (
              <button type="button" onClick={() => onGenerateAll(false)} disabled={busy} className="rn-btn rn-btn-pri">
                <Sparkles aria-hidden /> {painted ? "Generate missing" : "Generate all images"}
              </button>
            )}

            <button type="button" onClick={() => void exportZip()} disabled={!painted || zip.busy} className="rn-btn">
              {zip.busy ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Package aria-hidden />} Export ZIP
            </button>

            <LinkedInPdfButton doc={doc} painted={painted} painting={busy} onBeforeExport={onFlushSave} />
          </div>

          {zip.note && (
            <Notice onDismiss={() => setZip({ busy: false, note: "" })} className="shrink-0">
              {zip.note}
            </Notice>
          )}

          {notes.length > 0 && (
            <Notice role="alert" onDismiss={onDismissNotes} className="shrink-0">
              <span className="flex flex-col gap-1">
                {notes.map((note, i) => (
                  <StatusMark key={i} tone="bad" wrap>
                    {note}
                  </StatusMark>
                ))}
              </span>
            </Notice>
          )}

          {info && (
            <Notice onDismiss={() => dismissInfo(doc.id)} className="shrink-0">
              {info}
            </Notice>
          )}

          {paidImages.list}

          {conflicts && onResolveConflicts && (
            <Notice
              className="shrink-0"
              actions={
                <>
                  <button type="button" onClick={() => onResolveConflicts("saved")} className="rn-btn rn-btn-sm rn-btn-pri">
                    Reload
                  </button>
                  <button type="button" onClick={() => onResolveConflicts("mine")} className="rn-btn rn-btn-sm">
                    Keep mine
                  </button>
                </>
              }
            >
              <span className="font-medium">AI chat changed this carousel — reload to see its version.</span>{" "}
              <span className="text-ink2">
                {conflictWhere.length ? `You were editing ${conflictWhere.join(", ")} too: ` : ""}
                {conflicts.structure
                  ? "your version is shown and nothing is saved until you choose."
                  : "your version is shown here, AI chat's stays saved until you choose."}
              </span>
            </Notice>
          )}

          <div className="flex min-h-0 flex-1 gap-3">
            {view === "canvas" ? (
              <CanvasView {...viewProps} />
            ) : view === "swipe" ? (
              <SwipeView {...viewProps} />
            ) : view === "script" ? (
              <ScriptView {...viewProps} onUpdate={onUpdateSlide} />
            ) : (
              <>
                <nav aria-label="Slides" className="w-[110px] shrink-0 overflow-y-auto rounded-lg border border-line bg-panel max-[1060px]:w-[84px]">
                  <ol className="flex flex-col gap-2.5 p-2.5 max-[1060px]:p-2">
                    {doc.slides.map((s, i) => {
                      const own = ownPicture(s.imageUrl);
                      const now = slideState(s, isPainting(s, i));
                      return (
                        <li key={s.id} className="relative">
                          <button
                            type="button"
                            aria-pressed={i === at}
                            aria-label={slideName(s, i, isPainting(s, i))}
                            onClick={() => setActive(i)}
                            className={`block w-full cursor-pointer text-left ${FOCUS} ${frame(i === at)}`}
                          >
                            <SlideFrame slide={s} style={style} ratio={doc.ratio} credit={doc.credit} brandColors={brandColors} />
                          </button>
                          <span aria-hidden className="pointer-events-none absolute top-1 left-1 min-w-4 rounded-[3px] bg-panel px-1 text-center text-[11px] leading-4 font-semibold text-ink">
                            {i + 1}
                          </span>
                          {isPainting(s, i) ? (
                            <span aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/45">
                              <LoaderCircle className="size-4 animate-spin text-white motion-reduce:animate-none" />
                            </span>
                          ) : now.tone !== "bad" && own ? (
                            <a
                              href={own}
                              download={`slide-${String(i + 1).padStart(2, "0")}.png`}
                              aria-label={`Download slide ${i + 1} as a PNG`}
                              title="Download PNG"
                              className={`absolute right-1 bottom-1 flex size-6 items-center justify-center rounded bg-panel text-ink2 hover:bg-line hover:text-ink ${FOCUS}`}
                            >
                              <Download aria-hidden className="size-3.5" />
                            </a>
                          ) : (
                            <span aria-hidden className="pointer-events-none absolute right-1 bottom-1 rounded-[3px] bg-panel px-1 text-[11px] leading-4 text-ink">
                              {now.tone === "bad" ? "Failed" : "Draft"}
                            </span>
                          )}
                          {now.tone === "mid" && !isPainting(s, i) && (
                            <span aria-hidden className="pointer-events-none absolute top-1 right-1 rounded-[3px] bg-panel px-1 text-[11px] leading-4 text-ink">
                              Old text
                            </span>
                          )}
                        </li>
                      );
                    })}
                    <li>
                      <button type="button" onClick={addSlide} disabled={busy} className="rn-btn w-full px-0">
                        Add slide
                      </button>
                    </li>
                  </ol>
                </nav>

                {/* When it fits, the slide takes all the room that's left. In a very short window, this area scrolls. */}
                <section aria-label="Selected slide" className="flex min-w-0 flex-1 flex-col gap-2.5 overflow-y-auto">
                  {preset && (
                    <p className="flex shrink-0 items-center gap-2 text-ink2">
                      <Picture src={ownPicture(preset.cover)} alt="" className="h-[35px] w-7 shrink-0 object-cover" stand={<></>} eager />
                      <span className="min-w-0 truncate">{`gpt-image-2 paints each slide in this style · ${preset.name}`}</span>
                    </p>
                  )}

                  <div className={`flex min-h-44 flex-1 rounded-lg border border-line p-4 max-[1060px]:p-3 ${DOTS}`}>
                    <div className="flex min-w-0 flex-1 items-center justify-center [container-type:size]">
                      <div className={`relative ${frame(true)}`} style={{ width: `min(100cqw, 100cqh * ${RATIO[doc.ratio]})` }}>
                        <SlideFrame slide={slide} style={style} ratio={doc.ratio} credit={doc.credit} brandColors={brandColors} className="w-full" />
                        {!src && !painting && (
                          <span className="absolute top-2 right-2 rounded bg-panel px-1.5 text-[11px] leading-5 font-medium text-ink">Draft copy</span>
                        )}
                        {painting && (
                          <div role="status" className="absolute inset-0 flex items-center justify-center gap-2 bg-black/55 font-medium text-white">
                            <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> Painting…
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center justify-center gap-2">
                    <button type="button" onClick={() => setActive(at - 1)} disabled={at === 0} aria-label="Previous slide" title="Previous slide" className="rn-btn rn-btn-quiet rn-btn-icon">
                      <ChevronLeft aria-hidden />
                    </button>
                    {paintButton()}
                    {pngLink()}
                    <button
                      type="button"
                      onClick={() => setActive(at + 1)}
                      disabled={at === doc.slides.length - 1}
                      aria-label="Next slide"
                      title="Next slide"
                      className="rn-btn rn-btn-quiet rn-btn-icon"
                    >
                      <ChevronRight aria-hidden />
                    </button>
                  </div>

                  {trouble ||
                    older ||
                    (!src && !painting && (
                      <p className="mx-auto max-w-md shrink-0 text-center text-[11px] leading-4 text-ink2">
                        This flat preview is just your copy. Hit <span className="font-medium text-ink">Generate</span>
                        {` — the model paints it in the ${preset?.name ?? "selected"} style.`}
                      </p>
                    ))}
                </section>
              </>
            )}

            {narrow && (
              <aside aria-label="Slide" className="w-[264px] shrink-0 overflow-y-auto rounded-lg border border-line bg-panel">
                {panel}
              </aside>
            )}
          </div>
        </div>
      </Frame>
      {question ? <SecondCharge key={question.token} {...question} onAnswer={(yes) => void answerQuestion(doc.id, yes)} /> : paidImages.dialog}
    </>
  );
}
