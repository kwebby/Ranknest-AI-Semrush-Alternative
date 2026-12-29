/**
 * create_thumbnail — a Thumb AI thumbnail from AI chat, made by the code POST /api/thumbs/generate
 * runs (lib/thumbs/paint), in this order:
 *   1. Set up — one choice card before anything is saved or spent: the template (the user's
 *      Thumb AI library), the brand (any of their ready Brand Voices), the colours (the brand's,
 *      the template's, a curated palette or their own), the headline's exact words (*stars* mark
 *      the words that pop: the builder's emphasis), an optional subtitle and how many variations.
 *   2. The look, and the spend — a second card that is also the image spend's approval: quality
 *      (when the model takes one), the style, where the text sits, its effect and letter case, and
 *      the size, with the builder's defaults preselected and the model, count and price named.
 *      A card holds at most six fields (lib/ai/agent/runs.ts cleanChoice), so the builder's
 *      options are split between the two; every short one is a row of chips.
 *   3. Rendering one variation at a time, each kept and saved the moment it exists, Stop honoured up
 *      to the moment each one is sent, and the project's status always set at the end — a stopped
 *      project never stays "generating".
 *
 * The page and AI chat share one lock and one record of what's been paid for. When this thumbnail is
 * already being made (the same site, headline, subtitle and template), this joins that run, says so, and
 * never asks for a price. It ends at the first image that may have been charged for, and never tries again.
 *
 * The spec is built here, field by field, not from emptySpec(): its default person with no photo
 * makes the prompt invent somebody, and chat has no photo to give. The project is filed under the
 * chat's property (claimProjectProperty), or the Library would list it under General only.
 *
 * Server-only.
 */

import type { RunChoiceField, RunChoiceOption } from "@/lib/ai/agent/protocol";
import type { ImageModel } from "@/lib/ai/image-models";
import { ThumbRefused, findThumbRun, makeThumbs, thumbArrival, type ThumbDeps, type ThumbResult, type ThumbRun } from "@/lib/thumbs/paint";
import {
  emptyMatch,
  MAX_VARIATIONS,
  normalisePosition,
  POSITIONS,
  STYLE_PRESETS,
  TEXT_CASES,
  TEXT_EFFECTS,
  type Position,
  type TextEmphasis,
  type ThumbSpec,
} from "@/lib/thumbs/types";
import { artifact, askChoice, clean, define, fitLines, hint, isToolResult, list, num, pickEnum, plural, scopeOf, status, stopped, str } from "./kit";
import { services, type ToolServices } from "./services";
import { askSpendChoice, brandField, brandOf, colorsField, colorsOf, hexes, imageCostWords, imageModelWords, OPTION_ID_RE, readyBrands, sameOrigin } from "./social";
import type { ToolContext, ToolParameterSchema, ToolResult } from "./types";

const RATIOS = ["16:9", "9:16", "1:1"] as const;
type ThumbRatio = (typeof RATIOS)[number];
const RATIO_WORDS: Record<ThumbRatio, string> = { "16:9": "16:9 (YouTube)", "9:16": "9:16 (Shorts / Reels)", "1:1": "1:1 (square)" };
/** The size chips: the ratio and where it is used, short enough for a chip. */
const RATIO_CHIPS: Record<ThumbRatio, string> = { "16:9": "16:9 YouTube", "9:16": "9:16 Shorts / Reels", "1:1": "1:1 square" };
/** textStyle.colors: the prompt reads at most four, the first as the accent (lib/thumbs/prompt). */
const THUMB_COLORS = 4;
const HEADLINE_MAX = 80;
const SUBTITLE_MAX = 80;
/** Words one line may single out; the builder has no cap, a thumbnail read at 120px wide does. */
const EMPHASIS_MAX = 4;

/* ───────────────────────────── the builder's options ───────────────────────────── */

/** The builder's defaults (lib/thumbs/types emptySpec), what the cards preselect. */
export const THUMB_DEFAULTS = { style: "photoreal", position: "center-left" as Position, effect: "outline", textCase: "upper", quality: "medium" } as const;

const STYLE_IDS = STYLE_PRESETS.map((s) => s.v);
/** Words a user (or the model) uses for the builder's styles. */
const STYLE_ALIASES: Record<string, string> = {
  illustration: "cartoon",
  illustrated: "cartoon",
  comic: "cartoon",
  "3d render": "3d",
  render: "3d",
  realistic: "photoreal",
  photo: "photoreal",
  photographic: "photoreal",
  bold: "hypersaturated",
  vibrant: "hypersaturated",
  "minimal editorial": "minimal",
  editorial: "minimal",
  clean: "minimal",
};
/**
 * The effects the card offers: the builder's whole-line looks but "Plain" — lib/thumbs/prompt sets
 * an empty effect with a thick outline anyway, so its chip would paint exactly what "Thick outline"
 * paints. A "none" from the model is that outline.
 */
const EFFECTS = TEXT_EFFECTS.filter((e) => e.v !== "none");
const CASE_IDS = TEXT_CASES.map((c) => c.v);
const CASE_ALIASES: Record<string, string> = { caps: "upper", "all caps": "upper", uppercase: "upper", "title case": "title", "sentence case": "sentence", lowercase: "lower" };
/** The qualities a card can offer and gpt-image-2 / OpenRouter name the same way ("auto" is the model's own pick, not a choice). */
const QUALITIES = ["low", "medium", "high"] as const;

const key = (value: unknown): string => String(value ?? "").trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");

export function styleOf(value: unknown): string {
  const k = key(value);
  if (!k) return THUMB_DEFAULTS.style;
  const id = STYLE_IDS.find((v) => v === k.replace(/ /g, "")) ?? STYLE_IDS.find((v) => v === k) ?? STYLE_ALIASES[k];
  return id ?? STYLE_PRESETS.find((s) => s.l.toLowerCase() === k)?.v ?? THUMB_DEFAULTS.style;
}

export function positionOf(value: unknown): Position {
  const k = key(value).replace(/centre/g, "center").replace(/middle/g, "center").replace(/^center center$/, "center");
  if (!k) return THUMB_DEFAULTS.position;
  const dashed = k.replace(/ /g, "-");
  // "top" / "bottom" alone mean the middle of that row; "left" / "right" the middle row (as stored before the grid).
  if (dashed === "top" || dashed === "bottom") return `${dashed}-center` as Position;
  return POSITIONS.some((p) => p.v === dashed) || ["left", "center", "right"].includes(dashed) ? normalisePosition(dashed) : THUMB_DEFAULTS.position;
}

export function effectOf(value: unknown): string {
  const k = key(value);
  if (!k || k === "none" || k === "plain") return THUMB_DEFAULTS.effect;
  return EFFECTS.find((e) => e.v === k || e.l.toLowerCase() === k)?.v ?? (k === "drop shadow" ? "shadow" : k === "metallic" ? "chrome" : THUMB_DEFAULTS.effect);
}

export function caseOf(value: unknown): string {
  const k = key(value);
  return CASE_IDS.find((c) => c === k) ?? CASE_ALIASES[k] ?? THUMB_DEFAULTS.textCase;
}

/**
 * The text positions the card offers: the builder's 3×3 grid but the bottom right corner, where
 * YouTube lays the video's duration over the thumbnail. Offered when the model asked for it.
 */
function positionOptions(asked: Position): RunChoiceOption[] {
  return POSITIONS.filter((p) => p.v !== "bottom-right" || asked === "bottom-right").map((p) => ({ id: p.v, label: p.l }));
}

/** The qualities this model takes, in the card's order; none when it takes neither. */
export function qualityOptions(model: Pick<ImageModel, "qualities">): string[] {
  return QUALITIES.filter((q) => model.qualities?.includes(q));
}

/**
 * "Fix *SEO* in 10 minutes" → the line as the image shows it and the starred words, which the spec
 * gives the builder's highlight treatment. Stray stars are dropped.
 */
export function starredWords(value: unknown, max: number): { text: string; words: string[] } {
  const words: string[] = [];
  const text = String(value ?? "")
    .replace(/\*+([^*\n]+?)\*+/g, (_, word: string) => {
      const w = word.trim();
      if (w) words.push(w);
      return w;
    })
    .replace(/\*/g, "");
  const line = clean(text, max);
  const kept = [...new Set(words.map((w) => clean(w, 40)))].filter((w) => w && line.toLowerCase().includes(w.toLowerCase()));
  return { text: line, words: kept.slice(0, EMPHASIS_MAX) };
}

/** The headline with the model's emphasis words starred, as the card's starting text. */
export function starWords(line: string, words: readonly string[]): string {
  let out = line;
  for (const word of words.slice(0, EMPHASIS_MAX)) {
    const w = word.replace(/\*/g, "").trim();
    if (!w) continue;
    const at = out.toLowerCase().indexOf(w.toLowerCase());
    // Only a word not already inside a starred stretch, so two overlapping asks do not nest stars.
    if (at === -1 || (out.slice(0, at).match(/\*/g)?.length ?? 0) % 2 === 1) continue;
    out = `${out.slice(0, at)}*${out.slice(at, at + w.length)}*${out.slice(at + w.length)}`;
  }
  return out;
}

/* ───────────────────────────── the model and its price ───────────────────────────── */

/**
 * The model a thumbnail is rendered with: GPT Image 2 on the user's OpenAI key (what Thumb AI
 * uses by default), else an OpenRouter model that can take the template as a reference and make
 * a wide frame — Gemini's image model when it is listed (strong text, cheap), else the cheapest
 * priced one. Null when neither key is set.
 */
export function thumbModel(listing: { models: ImageModel[]; openaiConfigured: boolean; openrouterConfigured: boolean }): ImageModel | null {
  if (listing.openaiConfigured) {
    return listing.models.find((m) => m.provider === "openai" && m.id === "gpt-image-2") ?? listing.models.find((m) => m.provider === "openai") ?? null;
  }
  if (!listing.openrouterConfigured) return null;
  const usable = listing.models.filter((m) => m.provider === "openrouter" && m.wide && m.maxReferences > 0);
  const priced = usable.filter((m) => m.pricePerImage != null).sort((a, b) => (a.pricePerImage ?? 0) - (b.pricePerImage ?? 0));
  return priced.find((m) => /gemini.*image|nano.?banana/i.test(`${m.id} ${m.name}`)) ?? priced[0] ?? usable[0] ?? null;
}

/**
 * What `n` images cost on the render card. With quality chips on the card the price is said at high
 * (the listed rate) and "less" below it: the card cannot know the pick before it is made.
 */
function renderCostLine(model: ImageModel, n: number, qualities: readonly string[]): string {
  const images = `${n} image${n === 1 ? "" : "s"} ${imageModelWords(model)}`;
  if (model.provider === "openai" && qualities.includes("high")) return `${images}: ${imageCostWords(model, n, "high")}, less at medium or low quality`;
  return `${images}: ${imageCostWords(model, n)}`;
}

/* ───────────────────────────── the shared run ───────────────────────────── */

/** Thumb AI's engine (lib/thumbs/paint), using the services tests can replace. */
export const thumbDeps = (s: ToolServices): Partial<ThumbDeps> => ({
  saveProject: s.saveThumbProject,
  getProject: s.getThumbProject,
  claimProperty: s.claimThumbProjectProperty,
  addVariants: s.addThumbVariants,
  replaceVariant: s.replaceThumbVariant,
  setStatus: s.setThumbProjectStatus,
  render: s.renderThumbVariants,
  listTemplates: s.listThumbTemplates,
});

/** What to tell the model about a problem that a person has to settle. */
export const ASK_ON_PAGE = "Tell the user exactly that. Do not make it again: they can do that on the thumbnail's page, which shows what is waiting and asks before any second charge.";

/** Waits for a run that somebody else started. Null when Stop was pressed: the run goes on. */
async function untilDone(run: ThumbRun, signal: AbortSignal | undefined): Promise<ThumbResult | null> {
  if (!signal) return run.done;
  if (signal.aborted) return null;
  let stop!: () => void;
  const pressed = new Promise<null>((go) => {
    stop = () => go(null);
    signal.addEventListener("abort", stop);
  });
  return Promise.race([run.done, pressed]).finally(() => signal.removeEventListener("abort", stop));
}

/**
 * This thumbnail is already being made, so wait for that and show it. Nothing new is started or paid for.
 * `approved` says that the price card had already been answered.
 */
async function joinRun(ctx: ToolContext, run: ThumbRun, name: string, approved: boolean): Promise<ToolResult> {
  status(ctx, "Joining the thumbnail that's already being made");
  const said = `It was already being made ${run.by === "page" ? "on its page" : "in AI chat"}, so this joined it. Nothing new was started or charged here${approved ? ", and the price the user approved was not used" : ", and no price was asked"}.`;
  let result: ThumbResult | null;
  try {
    result = await untilDone(run, ctx.signal);
  } catch (err) {
    return hint(`The thumbnail that was already being made for “${name}” failed: ${clean((err as Error).message, 200)}`, "/ai/thumbnails", said);
  }
  if (!result) return stopped("Stopped waiting. The thumbnail is still being made where it was started, and nothing was charged here.");
  const href = `/ai/thumbnails/${result.projectId}`;
  const why = result.problem?.message ?? result.errors[0] ?? "";
  if (!result.made.length) {
    return hint(
      `The thumbnail that was already being made for “${name}” ended without an image${why ? `: ${clean(why, 400)}` : "."}`,
      href,
      `${said}${result.problem ? ` ${ASK_ON_PAGE}` : ""}`,
    );
  }
  artifact(ctx, { id: `thumbnail:${result.projectId}`, kind: "image", title: name, href, preview: { imageUrl: result.made[0].imageUrl } });
  return {
    raw: { projectId: result.projectId, seq: result.seq, variations: result.made.length, asked: 0, joined: true },
    summary: {
      headline: `Joined the thumbnail already being made for “${name}”: ${plural(result.made.length, "variation")} made, nothing charged here`,
      note: fitLines([
        said,
        `It has the settings it was started with, which can differ from what was picked here. It is saved in Thumb AI${result.seq ? ` (#${result.seq})` : ""}.`,
        ...(why ? [`Where it was started: ${clean(why, 400)}${result.problem ? ` ${ASK_ON_PAGE}` : ""}`] : []),
        "If the user still wants a different one, ask again: it is a new image spend, asked first.",
      ]),
      link: { href, label: "Open the thumbnail" },
    },
  };
}

/* ───────────────────────────── the tool ───────────────────────────── */

const params: ToolParameterSchema = {
  type: "object",
  properties: {
    title: { type: "string", description: "The headline on the thumbnail, in the user's words (a few words; up to ~6 read best). The user can change it on the setup card." },
    topic: { type: "string", description: "What the video is about." },
    background: { type: "string", description: "The scene behind the headline, if the user described one." },
    subtitle: { type: "string", description: "A smaller second line under the headline, only if the user wants one." },
    emphasis: { type: "array", items: { type: "string" }, description: "Words of the headline to make pop (a highlight block), if the user named any." },
    style: { type: "string", enum: STYLE_IDS, description: "The look (default photoreal); preselected on the card." },
    quality: { type: "string", enum: QUALITIES, description: "Image quality (default medium; high costs more); preselected on the card when the model takes it." },
    text_position: { type: "string", enum: POSITIONS.map((p) => p.v), description: "Where the headline sits (default center-left); preselected on the card." },
    effect: { type: "string", enum: EFFECTS.map((e) => e.v), description: "The headline's effect (default outline); preselected on the card." },
    case: { type: "string", enum: CASE_IDS, description: "Letter case (default upper); preselected on the card." },
    variations: { type: "number", description: "How many variations to render, 1-6 (default 3); preselected on the setup card." },
    ratio: { type: "string", enum: RATIOS, description: "16:9 (default, YouTube), 9:16 (Shorts / Reels), 1:1 (square); preselected on the card." },
  },
};

export const createThumbnailTool = define("create_thumbnail", params, async (args, ctx) => {
  const s = services();
  const title = clean(str(args.title, args.headline, args.text), HEADLINE_MAX);
  const topic = clean(str(args.topic, args.subject), 200);
  const background = clean(str(args.background, args.scene), 300);
  if (!title && !topic) return hint("What should the thumbnail say? A headline (a few words) and what the video is about.");
  const askedCount = num(args.variations ?? args.count ?? args.variationCount, 3, 1, MAX_VARIATIONS);
  const askedRatio = pickEnum(args.ratio ?? args.aspectRatio, RATIOS, "16:9");
  const askedStyle = styleOf(args.style ?? args.stylePreset);
  const askedPosition = positionOf(args.text_position ?? args.position ?? args.textPosition);
  const askedEffect = effectOf(args.effect);
  const askedCase = caseOf(args.case ?? args.text_case ?? args.textCase);
  const askedSubtitle = clean(str(args.subtitle), SUBTITLE_MAX);
  const askedEmphasis = list(args.emphasis, EMPHASIS_MAX).map((w) => clean(w, 40));

  // Which model renders it, and is its key set: settled before the user is asked to set anything up.
  const listing = await s.listImageModels({ referenceOnly: false }).catch(() => null);
  const model = listing ? thumbModel(listing) : null;
  if (!model) {
    return hint("A thumbnail needs an image model — add an OpenAI API key (or an OpenRouter key) in Settings → API keys.", "/settings", "Nothing was made or spent.");
  }
  const qualities = qualityOptions(model);
  const askedQuality = pickEnum(args.quality, QUALITIES, THUMB_DEFAULTS.quality);

  // 1. Set up, before anything is saved or spent.
  const [templates, brands] = await Promise.all([s.listThumbTemplates().catch(() => []), readyBrands(s)]);
  const offered = templates.filter((t) => OPTION_ID_RE.test(t.id)).slice(0, 59);
  const templateOptions: RunChoiceOption[] = offered.map((t) => {
    const cover = sameOrigin(t.cover);
    const colors = hexes(t.colors);
    const about = [t.channel, t.topic].filter(Boolean).join(" · ");
    return {
      id: t.id,
      label: clean(t.name || "Template", 70),
      ...(about ? { detail: clean(about, 200) } : {}),
      ...(cover ? { imageUrl: cover } : {}),
      ...(colors.length ? { colors } : {}),
    };
  });
  const brand = brandField(brands, { property: ctx.siteUrl });
  const colors = colorsField({
    brand,
    template: { key: "template", label: "Template colours", detail: "Copied from the template's image (the image model's own pick with no template)." },
  });
  const counts = [...new Set([1, 2, 3, 4, askedCount])].sort((a, b) => a - b);
  const setup: RunChoiceField[] = [
    {
      key: "template",
      label: "Template",
      kind: "gallery",
      options: [{ id: "none", label: "No template", detail: "Designed from your headline and topic alone." }, ...templateOptions],
      default: "none",
      ...(offered.length ? {} : { hint: "Add templates in Thumb AI to design from one." }),
    },
    ...(brand ? [brand] : []),
    colors,
    {
      key: "headline",
      label: "Headline",
      kind: "text",
      options: [],
      default: starWords(title || clean(topic, HEADLINE_MAX), askedEmphasis),
      // Room for the stars around a few words; the line itself is cut to HEADLINE_MAX.
      maxLength: HEADLINE_MAX + 2 * EMPHASIS_MAX,
      hint: "Up to ~6 words reads best. Put *stars* around a word to make it pop. Leave it empty for no text on the image.",
    },
    {
      key: "subtitle",
      label: "Subtitle",
      kind: "text",
      options: [],
      default: askedSubtitle,
      maxLength: SUBTITLE_MAX + 2 * EMPHASIS_MAX,
      placeholder: "Optional smaller line under the headline",
    },
    { key: "variations", label: "Variations", kind: "single", options: counts.map((n) => ({ id: String(n), label: n === 1 ? "1 variation" : `${n} variations` })), default: String(askedCount) },
  ];
  const picked = await askChoice(ctx, {
    title: "Set up your thumbnail",
    detail: `For “${title || topic}”. Pick a template, ${brand ? "your brand and its colours" : "the colours"}, check the words and how many variations. The look and the price come next; nothing is made or spent until you render.${brand ? "" : " (No Brand Voice is built yet — build one in Brand Voice to use your brand here.)"}`,
    fields: setup,
  });
  if (isToolResult(picked)) return picked;

  const template = offered.find((t) => t.id === picked.template) ?? null;
  const head = starredWords(picked.headline, HEADLINE_MAX);
  const sub = starredWords(picked.subtitle, SUBTITLE_MAX);
  const headline = head.text;
  const n = num(picked.variations, askedCount, 1, MAX_VARIATIONS);
  const site = ctx.siteUrl ?? null;
  const name = headline || clean(topic, 80) || "Thumbnail";

  // It may be being made already, such as on its page. Joining that is free, so there's no price to ask.
  const already = findThumbRun({ site, title: headline, subtitle: sub.text, templateId: template?.id ?? null });
  if (already) return joinRun(ctx, already, name, false);

  // 2. The look and the spend, on one card: approving it renders.
  const look: RunChoiceField[] = [
    ...(qualities.length
      ? [{
          key: "quality",
          label: "Quality",
          kind: "single" as const,
          options: qualities.map((q) => ({ id: q, label: q[0].toUpperCase() + q.slice(1) })),
          default: qualities.includes(askedQuality) ? askedQuality : qualities.includes(THUMB_DEFAULTS.quality) ? THUMB_DEFAULTS.quality : qualities[Math.floor((qualities.length - 1) / 2)],
          hint: "Higher is sharper, slower and costs more. A thumbnail is judged at about 120px wide.",
        }]
      : []),
    { key: "style", label: "Look", kind: "single", options: STYLE_PRESETS.map((p) => ({ id: p.v, label: p.l })), default: askedStyle },
    { key: "position", label: "Text position", kind: "single", options: positionOptions(askedPosition), default: askedPosition },
    { key: "effect", label: "Text effect", kind: "single", options: EFFECTS.map((e) => ({ id: e.v, label: e.l })), default: askedEffect },
    { key: "case", label: "Letter case", kind: "single", options: TEXT_CASES.map((c) => ({ id: c.v, label: c.l })), default: askedCase },
    // The size was the model's guess and showed on no card: the user sees it, and can change it.
    { key: "size", label: "Size", kind: "single", options: RATIOS.map((r) => ({ id: r, label: RATIO_CHIPS[r] })), default: askedRatio },
  ];
  const styled = await askSpendChoice(ctx, {
    title: `Render ${n} thumbnail variation${n === 1 ? "" : "s"}${headline ? ` for “${headline}”` : ""}`,
    detail: `${renderCostLine(model, n, qualities)}. Saved in Thumb AI. Set the look, then render.`,
    fields: look,
    spend: "image",
    submitLabel: `Render ${n === 1 ? "1 variation" : `${n} variations`}`,
  });
  if (isToolResult(styled)) return styled;
  // The yes has just arrived. A run of this thumbnail that ends while the rest is got ready is joined too.
  const arrival = thumbArrival();

  const ratio = pickEnum(styled.size, RATIOS, askedRatio);
  const quality = qualities.length ? pickEnum(styled.quality, QUALITIES, THUMB_DEFAULTS.quality) : THUMB_DEFAULTS.quality;
  const style = styleOf(styled.style);
  const position = positionOf(styled.position);
  const effect = effectOf(styled.effect);
  const textCase = caseOf(styled.case);
  const brandProperty = brandOf(picked.brand);
  const brandName = brandProperty ? (brand?.options.find((o) => o.id === picked.brand)?.label ?? brandProperty) : "";
  // The brand's palette and heading font as carousels resolve them (brand colours plus a neutral).
  const resolved = brandProperty ? await s.resolveCarouselBrand({ source: "brand-brain", colors: [], property: brandProperty }, null).catch(() => null) : null;
  const wanted = colorsOf(picked.colors);
  let textColors: string[] = [];
  let colorWords: string;
  if (wanted.kind === "exact") {
    textColors = wanted.colors.slice(0, THUMB_COLORS);
    colorWords = wanted.label;
  } else if (wanted.kind === "brand" && brandProperty && hexes(resolved?.colors).length) {
    textColors = hexes(resolved?.colors, THUMB_COLORS);
    colorWords = `${brandName}'s brand colours`;
  } else {
    // What actually happens: a template's palette is copied from its image; with none, the image
    // model picks. Said with why, when the user asked for brand colours and none could be used.
    const own = template ? "the template's colours" : "the image model's own pick";
    const why =
      wanted.kind !== "brand" ? (template ? "" : "no template") : brandProperty ? `${brandName} has no brand colours` : "Brand colours was picked with no brand";
    colorWords = why ? `${own} (${why})` : own;
  }
  const font = brandProperty && resolved?.fontHeading ? clean(resolved.fontHeading, 80) : "bold";
  const emphasis: TextEmphasis[] = [
    ...(headline ? head.words.map((text, i) => ({ id: `h${i + 1}`, target: "headline" as const, text, treatment: "highlight", color: "" })) : []),
    ...(sub.text ? sub.words.map((text, i) => ({ id: `s${i + 1}`, target: "subtitle" as const, text, treatment: "highlight", color: "" })) : []),
  ];

  const spec: ThumbSpec = {
    title: headline,
    templateId: template?.id ?? null,
    // No one in the frame: a person with no photo makes the prompt invent somebody.
    persons: [],
    background: { prompt: background || (topic ? `a striking, simple scene that says “${topic}” at a glance` : "") },
    textStyle: {
      font,
      colors: textColors,
      position,
      effect,
      textCase,
      subtitle: sub.text,
      subtitleFont: "condensed",
      subtitleEffect: "none",
      emphasis,
    },
    extras: { accessories: [], stylePreset: style, screenshots: [], screenshotPosition: "center" },
    variationCount: n,
    modelId: model.id,
    provider: model.provider,
    aspectRatio: ratio,
    // "Template colours" copies the template's palette; everything else is authored.
    matchTemplate: { ...emptyMatch(), colors: wanted.kind !== "exact" && !textColors.length && !!template },
    quality,
    resolution: "",
  };

  // 3. Save it, file it under the chat's property, and render one variation at a time.
  let started: ReturnType<typeof makeThumbs>;
  try {
    started = makeThumbs({
      projectId: null,
      site,
      spec,
      count: n,
      by: "chat",
      templateCover: template?.cover ?? null,
      ended: arrival.ended,
      signal: ctx.signal,
      onProgress: (i, total) => status(ctx, `Rendering variation ${i + 1} of ${total}`, i, total),
      // Two failures in a row (a refusal, a missing key) will not get better on the next one.
      giveUpAfter: 2,
      joinAlike: true,
      onMade: (made) => s.recordThumb({ id: made.projectId, title: spec.title, spec, variants: made.made.length }, scopeOf(ctx), made.site),
      deps: thumbDeps(s),
    });
  } catch (err) {
    if (!(err instanceof ThumbRefused)) throw err;
    return hint(err.message, err.more.projectId ? `/ai/thumbnails/${err.more.projectId}` : "/ai/thumbnails", "Nothing was made or spent.");
  } finally {
    arrival.leave();
  }
  if (started.joined) return joinRun(ctx, started.run, name, true);

  let result: ThumbResult;
  try {
    result = await started.run.done;
  } catch (err) {
    if (!(err instanceof ThumbRefused)) throw err;
    return hint(err.message, "/ai/thumbnails", "Nothing was rendered or spent.");
  }
  const { stoppedAt, problem } = result;
  const saved = { id: result.projectId, seq: result.seq };
  const href = `/ai/thumbnails/${saved.id}`;
  const made = result.made.length;
  const first = result.made[0]?.imageUrl ?? null;
  const errors = result.errors.map((e) => clean(e, problem ? 400 : 200));

  if (!made) {
    if (problem) {
      return hint(
        `No thumbnail variation was ${problem.started ? "saved" : "started"}: ${clean(problem.message, 400)}`,
        href,
        `The project is saved in Thumb AI with its settings. ${ASK_ON_PAGE}`,
      );
    }
    if (ctx.signal?.aborted) return hint("Stopped before any variation was rendered.", href, "The user pressed Stop. Nothing was made. Do not start it again unless they ask.");
    return hint(`No thumbnail variation could be rendered${errors.length ? `: ${clean(errors[0], 200)}` : "."}`, href, "The project is saved in Thumb AI with its settings; the user can try again there, or with another image model.");
  }

  artifact(ctx, {
    id: `thumbnail:${saved.id}`,
    kind: "image",
    title: headline || clean(topic, 120) || "Thumbnail",
    href,
    ...(first ? { preview: { imageUrl: first } } : {}),
  });
  const stopNote = stoppedAt !== null ? " before Stop" : "";
  const label = (opts: readonly { v: string; l: string }[], v: string) => opts.find((x) => x.v === v)?.l ?? v;
  return {
    raw: { projectId: saved.id, seq: saved.seq ?? null, variations: made, asked: n, model: model.id, template: template?.id ?? null, brand: brandProperty },
    summary: {
      headline: `Made ${made === n ? "" : `${made} of `}${n} thumbnail variation${n === 1 ? "" : "s"}${stopNote} for “${clean(headline || topic, 80)}”`,
      note: fitLines([
        `Made with template: ${template ? clean(template.name, 70) : "none"}; brand: ${brandProperty ? brandName : "none"}; colours: ${colorWords}; ${RATIO_WORDS[ratio]}; ${model.name}${qualities.length ? ` at ${quality} quality` : ""}.`,
        `Look: ${label(STYLE_PRESETS, style)}; text ${label(POSITIONS.map((p) => ({ v: p.v, l: p.l.toLowerCase() })), position)}, ${label(EFFECTS, effect).toLowerCase()}, ${label(TEXT_CASES, textCase)}.`,
        headline ? `Headline on the image: “${headline}”${sub.text ? `, subtitle “${sub.text}”` : ""}${emphasis.length ? `; highlighted: ${emphasis.map((e) => `“${e.text}”`).join(", ")}` : ""}.` : "No text on the image: the user left the headline empty.",
        `Saved in Thumb AI${saved.seq ? ` (#${saved.seq})` : ""}: the user picks the best there. thumbnail_customise re-renders one variation with a direction, thumbnail_more adds variations (both image spends, asked first).`,
        ...(problem ? [`It stopped there. ${ASK_ON_PAGE}`] : []),
        ...(errors.length ? [`Failed: ${errors.join("; ")}`] : []),
      ]),
      link: { href, label: "Open the thumbnail" },
    },
  };
});
