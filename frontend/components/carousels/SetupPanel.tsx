"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, AtSign, FileUp, Globe, GalleryHorizontalEnd, LoaderCircle, Palette, Plus, Rows3, Search, Type, Upload, X } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { SiteInput } from "@/components/settings/primitives";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Pager } from "@/components/ui/Pager";
import { Segmented } from "@/components/v2/Segmented";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { ModelPicker } from "@/components/thumbs/ModelPicker";
import { CAROUSEL_TEMPLATES } from "@/lib/carousels/templates";
import { RATIO_DIMS, type CarouselRatio, type CarouselTemplate, type GenQuality, type SourceKind } from "@/lib/carousels/types";
import type { EditorBrandConfig, GeneratePayload } from "@/lib/carousels/useCarousels";
import { AddTemplate } from "./AddTemplate";
import { TemplateCard, TemplateRow } from "./TemplateCard";
import { Blank, FOCUS, Panel, Picture, StepBar, Steps, Tick, ownPicture, plural } from "./parts";

/**
 * A new carousel in two steps: pick a style, then fill in the source, format, brand and credit.
 * "Generate carousel" sends all of it in one request. Nothing before that writes anything or spends.
 *
 * The styles are the user's own templates, newest first, then the ones that come with the app.
 *
 * Defaults: 7 slides, 4:5, medium quality.
 */

const SOURCES: { kind: SourceKind; label: string; icon: ReactNode }[] = [
  { kind: "topic", label: "Topic", icon: <Type aria-hidden /> },
  { kind: "url", label: "Web URL", icon: <Globe aria-hidden /> },
  { kind: "youtube", label: "YouTube", icon: <BrandIcon name="youtube" size={16} showTitle={false} /> },
  { kind: "pdf", label: "PDF", icon: <FileUp aria-hidden /> },
];

const QUALITIES: { value: GenQuality; label: string }[] = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

/** GSC property URLs are `sc-domain:` or full origins — the credit line wants a bare host. */
const cleanDomain = (value: string) =>
  value
    .replace(/^sc-domain:/, "")
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/\/$/, "");

/** Styles on a page. "All slides" shows a whole row for each, so it shows fewer. */
const PER_PAGE = { covers: 20, slides: 8 } as const;

export function SetupPanel({
  onGenerate,
  busy,
  children,
}: {
  onGenerate: (payload: GeneratePayload) => void;
  busy: boolean;
  /** What goes above the steps: an error, and the recent carousels. */
  children?: ReactNode;
}) {
  const { selected } = useProperty();

  const [step, setStep] = useState(1);
  const [presetId, setPresetId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [refPage, setRefPage] = useState(0);
  const [view, setView] = useState<keyof typeof PER_PAGE>("covers");
  const [removing, setRemoving] = useState<CarouselTemplate | null>(null);
  const [modelId, setModelId] = useState("gpt-image-2");
  const [provider, setProvider] = useState<"openai" | "openrouter">("openai");
  const [templates, setTemplates] = useState<CarouselTemplate[]>([]);
  const [showAdd, setShowAdd] = useState(false);

  const [kind, setKind] = useState<SourceKind>("topic");
  const [topic, setTopic] = useState("");
  const [url, setUrl] = useState("");
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [research, setResearch] = useState(false);
  const [uploading, setUploading] = useState(false);

  const [slideCount, setSlideCount] = useState(7);
  const [ratio, setRatio] = useState<CarouselRatio>("4:5");
  const [quality, setQuality] = useState<GenQuality>("medium");

  const [brandSource, setBrandSource] = useState<EditorBrandConfig["source"]>(
    selected ? "brand-brain" : "none",
  );
  const [colors, setColors] = useState<string[]>(["#111111", "#ff3b30", "#f5f3ee"]);
  const [fontHeading, setFontHeading] = useState("");
  const [fontBody, setFontBody] = useState("");
  const [logoUrl, setLogoUrl] = useState<string | null>(null);

  const propertyDomain = useMemo(() => (selected ? cleanDomain(selected.siteUrl) : ""), [selected]);
  const [handle, setHandle] = useState("");
  const [website, setWebsite] = useState("");
  const [showOnAll, setShowOnAll] = useState(true);
  const [name, setName] = useState("");

  const scroller = useRef<HTMLDivElement>(null);
  const pdfInput = useRef<HTMLInputElement>(null);
  const logoInput = useRef<HTMLInputElement>(null);

  const allRefs = useMemo(() => [...templates, ...CAROUSEL_TEMPLATES], [templates]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allRefs;
    return allRefs.filter((r) =>
      `${r.name} ${r.topic} ${r.hook} ${r.style}`.toLowerCase().includes(q),
    );
  }, [allRefs, query]);

  // The library grows with every template the user adds, so the picker has pages
  // rather than rendering the whole catalogue at once.
  const perPage = PER_PAGE[view];
  const refPageCount = Math.max(1, Math.ceil(filtered.length / perPage));
  const pagedRefs = filtered.slice(refPage * perPage, (refPage + 1) * perPage);
  useEffect(() => setRefPage(0), [query, view]);

  const selectedRef = useMemo(
    () => allRefs.find((r) => r.id === presetId) ?? null,
    [allRefs, presetId],
  );

  const loadTemplates = useCallback(async () => {
    const json = (await fetch("/api/carousels/templates", { cache: "no-store" })
      .then((r) => r.json())
      .catch(() => null)) as { templates?: CarouselTemplate[] } | null;
    setTemplates(json?.templates ?? []);
  }, []);

  useEffect(() => {
    void Promise.resolve().then(() => loadTemplates());
  }, [loadTemplates]);

  const onTemplateAdded = useCallback((template: CarouselTemplate) => {
    setTemplates((prev) => [template, ...prev.filter((t) => t.id !== template.id)]);
    setPresetId(template.id);
    setShowAdd(false);
  }, []);

  /** Asked first, in the dialog at the end of this component. */
  const deleteTemplate = useCallback(
    async (id: string) => {
      setRemoving(null);
      await fetch(`/api/carousels/templates/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
      setPresetId((prev) => (prev === id ? null : prev));
      void loadTemplates();
    },
    [loadTemplates],
  );

  const creditSite = website || propertyDomain;

  const sourceReady =
    kind === "pdf"
      ? !!fileUrl
      : kind === "topic"
        ? topic.trim().length > 1
        : url.trim().length > 4 || topic.trim().length > 1;

  const canGenerate = !busy && !!presetId && sourceReady;
  const why = sourceReady ? undefined : kind === "pdf" ? "Upload a PDF first" : kind === "topic" ? "Type a topic first" : "Add a link or a topic first";

  async function upload(file: File, target: "pdf" | "logo") {
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const json = (await fetch("/api/carousels/upload", { method: "POST", body: form }).then((r) =>
        r.json(),
      )) as { url?: string; name?: string } | null;
      if (!json?.url) return;
      if (target === "pdf") {
        setFileUrl(json.url);
        setFileName(json.name ?? file.name);
      } else {
        setLogoUrl(json.url);
      }
    } finally {
      setUploading(false);
    }
  }

  function submit() {
    if (!canGenerate) return;
    const source = {
      kind,
      topic: topic.trim(),
      url: kind === "url" || kind === "youtube" ? url.trim() : undefined,
      fileUrl: kind === "pdf" ? (fileUrl ?? undefined) : undefined,
      fileName: kind === "pdf" ? (fileName ?? undefined) : undefined,
      research,
      styleOverride: selectedRef?.imagePrompt,
      bodyStyleOverride: selectedRef?.bodyPrompt,
      templateColors: selectedRef?.colors,
    };
    const brand: EditorBrandConfig =
      brandSource === "custom"
        ? {
            source: "custom",
            colors: colors.filter(Boolean),
            fontHeading: fontHeading || undefined,
            fontBody: fontBody || undefined,
            logoUrl,
          }
        : brandSource === "brand-brain"
          ? { source: "brand-brain", property: selected?.siteUrl ?? null, colors: [] }
          : { source: "none", colors: [] };

    onGenerate({
      title: name.trim(),
      presetId: selectedRef?.id ?? "",
      ratio,
      slideCount,
      quality,
      modelId,
      provider,
      source,
      brand,
      credit: { handle: handle.trim(), website: cleanDomain(creditSite), showOnAll },
      property: selected?.siteUrl ?? null,
    });
  }

  const goTo = (next: number) => {
    setStep(next);
    scroller.current?.scrollTo({ top: 0 });
  };
  const tile = (r: CarouselTemplate) => ({
    r,
    active: presetId === r.id,
    onSelect: () => setPresetId(r.id),
    onOpen: () => {
      setPresetId(r.id);
      goTo(2);
    },
    onDelete: r.custom ? () => setRemoving(r) : undefined,
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Room at the end for the corner buttons, which sit just above the bar. */}
      <div ref={scroller} className="mb-3 flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-4 pb-14 text-xs *:shrink-0">
        {children}

        <div className="sticky top-0 z-10 -mx-4 flex min-h-10 flex-wrap items-center justify-between gap-2 bg-bg px-4 py-1">
          <Steps
            steps={[
              { label: "Style", open: true },
              { label: "Details", open: !!presetId },
            ]}
            current={step - 1}
            onStep={(i) => goTo(i + 1)}
          />
          {step === 1 && (
            <Segmented
              label="View"
              options={[
                { value: "covers", label: "Covers", icon: GalleryHorizontalEnd },
                { value: "slides", label: "All slides", icon: Rows3 },
              ]}
              value={view}
              onChange={setView}
            />
          )}
        </div>

        {step === 1 && (
          <section aria-labelledby="choose-style" className="flex flex-col gap-3">
            <div>
              <h2 id="choose-style" className="font-semibold text-ink">
                Choose a style
              </h2>
              <p className="mt-0.5 text-ink2">{`Pick one of ${allRefs.length} templates. Your slides are generated in its look.`}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="relative block w-80 max-w-full">
                <span className="sr-only">Search styles</span>
                <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink3" />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search styles and topics…" className="rn-in pl-8" />
              </label>
              <button type="button" onClick={() => setShowAdd(true)} aria-haspopup="dialog" className="rn-btn">
                <Plus aria-hidden /> Add template
              </button>
            </div>

            <p className="text-[11px] leading-4 text-ink2">
              Hover a style to preview all its slides. Click to select it, or double-click to select it and continue. To turn
              your own slides into a style, choose Add template.
            </p>

            {filtered.length === 0 ? (
              <Blank>
                <p>{`No styles match “${query.trim()}”.`}</p>
              </Blank>
            ) : view === "covers" ? (
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(126px,1fr))] gap-x-3 gap-y-3.5 p-1">
                {pagedRefs.map((r) => (
                  <li key={r.id}>
                    <TemplateCard {...tile(r)} />
                  </li>
                ))}
              </ul>
            ) : (
              <ul className="flex flex-col gap-2">
                {pagedRefs.map((r) => (
                  <li key={r.id}>
                    <TemplateRow {...tile(r)} />
                  </li>
                ))}
              </ul>
            )}

            <Pager page={refPage} pageCount={refPageCount} onChange={setRefPage} />
          </section>
        )}

        {step === 2 && (
          <>
            {selectedRef && (
              <section aria-label="Style" className="flex items-center gap-3 rounded-lg border border-line bg-panel px-4 py-2.5">
                <Picture src={ownPicture(selectedRef.cover)} className="h-[55px] w-11 shrink-0 object-cover" eager />
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] leading-4 text-ink2">Style</p>
                  <p className="truncate text-[13px] leading-5 font-semibold text-ink">{selectedRef.name}</p>
                  <p className="truncate text-ink2">{selectedRef.style}</p>
                </div>
                <span className="flex shrink-0 gap-1.5 max-[1060px]:hidden">
                  {selectedRef.colors.map((c) => (
                    <span key={c} role="img" aria-label={`Colour ${c}`} title={c} className="size-[18px] rounded border border-line2" style={{ background: c }} />
                  ))}
                </span>
                <button type="button" onClick={() => goTo(1)} className="rn-btn">
                  Change
                </button>
              </section>
            )}

            <div className="grid items-start gap-3.5 min-[1200px]:grid-cols-[minmax(0,1fr)_360px]">
              <div className="flex min-w-0 flex-col gap-3.5">
                <Panel title="What's it about?" note="Give a topic, or pull from a page, video or PDF.">
                  <div role="group" aria-label="Source" className="flex flex-wrap gap-1.5">
                    {SOURCES.map((s) => (
                      <button key={s.kind} type="button" aria-pressed={s.kind === kind} onClick={() => setKind(s.kind)} className={`rn-chip ${FOCUS}`}>
                        {s.icon} {s.label}
                      </button>
                    ))}
                  </div>

                  <label className="rn-label">
                    {kind === "topic" ? "Topic" : "Topic or angle (optional, steers the take)"}
                    <input
                      value={topic}
                      onChange={(e) => setTopic(e.target.value)}
                      placeholder={kind === "topic" ? "e.g. 7 ChatGPT prompts that save marketers 10 hours/week" : undefined}
                      className="rn-in"
                    />
                  </label>

                  {(kind === "url" || kind === "youtube") && (
                    <label className="rn-label">
                      {kind === "youtube" ? "Video link" : "Page link"}
                      <SiteInput
                        value={url}
                        onChange={(e) => setUrl(e.target.value)}
                        placeholder={kind === "youtube" ? "https://youtube.com/watch?v=…" : "https://example.com/blog-post"}
                      />
                    </label>
                  )}

                  {kind === "pdf" && (
                    <div>
                      <input
                        ref={pdfInput}
                        type="file"
                        accept="application/pdf,.pdf"
                        hidden
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void upload(f, "pdf");
                        }}
                      />
                      <button type="button" onClick={() => pdfInput.current?.click()} className="rn-btn h-auto min-h-8 max-w-full py-1.5 whitespace-normal">
                        {uploading ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Upload aria-hidden />}
                        <span className="min-w-0 text-left [overflow-wrap:anywhere]">{uploading ? "Uploading…" : fileName ? `Attached: ${fileName}` : "Upload a PDF"}</span>
                      </button>
                    </div>
                  )}

                  <Tick checked={research} onChange={(e) => setResearch(e.target.checked)}>
                    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                      Research the web for fresh facts with
                      <BrandIcon name="chatgpt" size={16} showLabel />
                      and
                      <BrandIcon name="perplexity" size={16} showLabel />
                    </span>
                  </Tick>
                </Panel>

                <Panel title="Brand" note="Colors, fonts and logo for the slides.">
                  <div role="group" aria-label="Brand source" className="flex flex-wrap gap-1.5">
                    <BrandChip active={brandSource === "brand-brain"} disabled={!selected} onClick={() => setBrandSource("brand-brain")}>
                      {selected ? (
                        <>
                          <SiteIcon site={selected.siteUrl} size={14} /> {`Brand Voice · ${cleanDomain(selected.siteUrl)}`}
                        </>
                      ) : (
                        <>
                          <Palette aria-hidden /> Brand Voice (no property)
                        </>
                      )}
                    </BrandChip>
                    <BrandChip active={brandSource === "custom"} onClick={() => setBrandSource("custom")}>
                      <Palette aria-hidden /> Custom
                    </BrandChip>
                    <BrandChip active={brandSource === "none"} onClick={() => setBrandSource("none")}>
                      Style default
                    </BrandChip>
                  </div>

                  {brandSource === "brand-brain" && <p className="text-[11px] leading-4 text-ink2">{"Pulls this property's brand colors, fonts, logo and voice automatically."}</p>}

                  {brandSource === "custom" && (
                    <>
                      <fieldset className="flex flex-col gap-2">
                        <legend className="mb-2 text-[11px] leading-4 text-ink2">Colors</legend>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                          {colors.map((c, i) => (
                            <span key={i} className="flex items-center gap-1">
                              <label className="flex items-center gap-1.5">
                                <input
                                  type="color"
                                  aria-label={`Color ${i + 1}`}
                                  value={/^#([0-9a-f]{6})$/i.test(c) ? c : "#000000"}
                                  onChange={(e) => setColors((prev) => prev.map((p, j) => (j === i ? e.target.value : p)))}
                                  className={COLOR_INPUT}
                                  title={c}
                                />
                                <span aria-hidden className="font-mono text-[11px] text-ink2">
                                  {c}
                                </span>
                              </label>
                              {colors.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => setColors((prev) => prev.filter((_, j) => j !== i))}
                                  aria-label={`Remove color ${i + 1}`}
                                  title="Remove"
                                  className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm"
                                >
                                  <X aria-hidden />
                                </button>
                              )}
                            </span>
                          ))}
                          {colors.length < 5 && (
                            <button type="button" onClick={() => setColors((prev) => [...prev, "#6366f1"])} className="rn-btn rn-btn-sm">
                              <Plus aria-hidden /> Add color
                            </button>
                          )}
                        </div>
                      </fieldset>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="rn-label">
                          Heading font
                          <input value={fontHeading} onChange={(e) => setFontHeading(e.target.value)} placeholder="e.g. Poppins" className="rn-in" />
                        </label>
                        <label className="rn-label">
                          Body font
                          <input value={fontBody} onChange={(e) => setFontBody(e.target.value)} placeholder="e.g. Inter" className="rn-in" />
                        </label>
                      </div>

                      <div className="flex items-center gap-2">
                        <input
                          ref={logoInput}
                          type="file"
                          accept="image/*"
                          hidden
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void upload(f, "logo");
                          }}
                        />
                        <button type="button" onClick={() => logoInput.current?.click()} className="rn-btn">
                          {uploading ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Upload aria-hidden />}
                          {uploading ? "Uploading…" : logoUrl ? "Logo added" : "Upload logo"}
                        </button>
                        {logoUrl && <Picture src={ownPicture(logoUrl)} alt="Your logo" className="size-8 rounded object-contain" eager />}
                      </div>
                    </>
                  )}
                </Panel>

                <Panel title="Credit" note="Your handle and site, always on the final CTA slide.">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="rn-label">
                      Handle
                      <span className="relative block">
                        <AtSign aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink3" />
                        <input
                          value={handle.replace(/^@/, "")}
                          onChange={(e) => setHandle("@" + e.target.value.replace(/^@/, ""))}
                          placeholder="yourhandle"
                          className="rn-in pl-8"
                        />
                      </span>
                    </label>
                    <label className="rn-label">
                      Website
                      <SiteInput value={website} onChange={(e) => setWebsite(e.target.value)} placeholder={propertyDomain || "yoursite.com"} />
                    </label>
                  </div>
                  <Tick checked={showOnAll} onChange={(e) => setShowOnAll(e.target.checked)}>
                    Show credit on every slide (not just the CTA)
                  </Tick>
                </Panel>
              </div>

              <div className="flex min-w-0 flex-col gap-3.5">
                <Panel title="Model" note="Which image model paints the slides." flush>
                  <ModelPicker
                    value={modelId}
                    variationCount={1}
                    onChange={(m) => {
                      setModelId(m.id);
                      setProvider(m.provider);
                    }}
                  />
                </Panel>

                <Panel title="Format" note="Slide count, size and image quality.">
                  <label className="rn-label">
                    {`Slides · ${slideCount}`}
                    <input type="range" min={3} max={12} value={slideCount} onChange={(e) => setSlideCount(Number(e.target.value))} className={`w-full accent-acc ${FOCUS}`} />
                    <span aria-hidden className="flex justify-between">
                      <span>3</span>
                      <span>12</span>
                    </span>
                  </label>

                  <div role="group" aria-label="Size" className="flex flex-col gap-1.5">
                    <p className="text-[11px] leading-4 text-ink2">Size</p>
                    <div className="flex flex-wrap gap-1.5">
                      {(Object.keys(RATIO_DIMS) as CarouselRatio[]).map((r) => (
                        <button key={r} type="button" aria-pressed={ratio === r} onClick={() => setRatio(r)} className={`rn-chip ${FOCUS}`}>
                          <span aria-hidden className="h-4 rounded-[1px] border-[1.5px] border-current" style={{ aspectRatio: r.replace(":", " / ") }} />
                          {r}
                        </button>
                      ))}
                    </div>
                    <p className="text-[11px] leading-4 text-ink2">{RATIO_DIMS[ratio].hint}</p>
                  </div>

                  <div role="group" aria-label="Image quality" className="flex flex-col gap-1.5">
                    <p className="text-[11px] leading-4 text-ink2">Image quality</p>
                    <div className="flex flex-wrap gap-1.5">
                      {QUALITIES.map((q) => (
                        <button key={q.value} type="button" aria-pressed={quality === q.value} onClick={() => setQuality(q.value)} className={`rn-chip ${FOCUS}`}>
                          {q.label}
                        </button>
                      ))}
                    </div>
                    <p className="text-[11px] leading-4 text-ink2">Higher means sharper text and more credits.</p>
                  </div>
                </Panel>
              </div>
            </div>
          </>
        )}
      </div>

      <StepBar>
        {step === 1 ? (
          <>
            <span role="status" className="min-w-0 flex-1 text-ink2">
              {presetId ? "Style selected" : `Pick a style (${allRefs.length})`}
            </span>
            <button type="button" onClick={() => presetId && goTo(2)} disabled={!presetId} className="rn-btn rn-btn-pri">
              Next <ArrowRight aria-hidden />
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={() => goTo(1)} className="rn-btn">
              <ArrowLeft aria-hidden /> Back
            </button>
            <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Carousel name (optional)" placeholder="Carousel name (optional)" className="rn-in min-w-40 flex-1" />
            <span className="shrink-0 text-ink2 tabular-nums">{`${plural(slideCount, "slide")} · ${ratio}`}</span>
            {/* On a wrapper, because a button that's off shows no tooltip in some browsers. */}
            <span title={why}>
              <button type="button" onClick={submit} disabled={!canGenerate} className="rn-btn rn-btn-pri">
                {busy && <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" />}
                {busy ? "Generating…" : "Generate carousel"}
              </button>
            </span>
          </>
        )}
      </StepBar>

      {showAdd && <AddTemplate onClose={() => setShowAdd(false)} onAdded={onTemplateAdded} />}
      {removing && (
        <ConfirmDialog
          title="Delete this template?"
          detail={`${removing.name}, ${plural(removing.slides, "slide")}`}
          onCancel={() => setRemoving(null)}
          onConfirm={() => void deleteTemplate(removing.id)}
        />
      )}
    </div>
  );
}

const COLOR_INPUT = `h-7 w-8 cursor-pointer rounded border border-line2 bg-transparent p-0.5 ${FOCUS}`;

function BrandChip({ active, disabled, onClick, children }: { active: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={active} disabled={disabled} onClick={onClick} className={`rn-chip max-w-full ${FOCUS}`}>
      {children}
    </button>
  );
}
