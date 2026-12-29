/**
 * create_carousel — a social carousel from AI chat, made the way the Carousels page makes one:
 * the carousel job reads the source and writes the slide script (startCarouselJob, Brand Voice
 * colours and fonts through resolveBrand), then each slide is painted in order through
 * lib/carousels/render, the code POST /api/carousels/image runs.
 *
 * The user decides every step, in this order, and is asked before every step that costs:
 *   1. Set up — one choice card before anything is written or spent: the template (the user's own,
 *      and the ones that come with the app), the brand (any of their ready Brand Voices),
 *      the colours (the brand's, the template's, a curated palette or their own), the size and the
 *      slide count. The page sends a template's style the same way (SetupPanel).
 *   2. The script — a spend card for the AI model, then the carousel job.
 *   3. The slides — an approval card showing the script, editable in place, with "Ask for
 *      changes" (at most MAX_REVISIONS rewrites). Approving it is the image spend's approval: no
 *      second card. Cancelling keeps the unpainted carousel, saved, to paint on its page later.
 *   4. Painting slide by slide (Stop is honoured between slides, so a Stop never starts — and
 *      pays for — another image), then the LinkedIn PDF (free: printed locally) into the Library.
 *
 * When the AI's script cannot be used, the carousel job saves generateSlides' stock placeholder
 * script instead and reports success; nothing is painted from that (placeholderScript), because
 * the user approved images of an AI-written carousel, not of "<topic> — point 2".
 *
 * The source can be a PDF already in this property's Library (`pdf`: its #number), copied
 * into the carousel file store the way the page's upload stores one and read by the same job; and
 * the setup card carries the credit line (handle and website, the page's Credit section).
 *
 * Server-only.
 */

import type { CarouselPdfResult } from "@/lib/carousels/pdf";
import { ENDS_RUN } from "@/lib/carousels/ends-run";
import { isOutdated } from "@/lib/carousels/made-from";
import { RenderSlideError, hasItsImage, slideRequest, waitForSlide } from "@/lib/carousels/render";
import { SAVE_TRIES, StaleCarouselError } from "@/lib/carousels/store";
import { CAROUSEL_TEMPLATES } from "@/lib/carousels/templates";
import type { BrandConfig, CarouselDoc, CarouselRatio, CarouselSlide, CarouselSource, CarouselTemplate, CreditConfig, GenQuality, SlideRole } from "@/lib/carousels/types";
import type { RunChoiceField, RunChoiceOption } from "@/lib/ai/agent/protocol";
import {
  artifact,
  askApproval,
  askChoice,
  askToSpend,
  asData,
  bool,
  clean,
  define,
  fitLines,
  hint,
  isToolResult,
  num,
  offLimits,
  pickEnum,
  plural,
  rememberJob,
  scopeOf,
  startDetached,
  status,
  stopped,
  str,
} from "./kit";
import { pollJob, waitEnded } from "./jobs";
import { services, type ToolServices } from "./services";
import { brandField, brandOf, colorsField, colorsOf, hexes, OPTION_ID_RE, readyBrands, sameOrigin } from "./social";
import type { ToolContext, ToolParameterSchema, ToolResult } from "./types";

const RATIOS: readonly CarouselRatio[] = ["4:5", "1:1", "9:16"];
const QUALITIES: readonly GenQuality[] = ["low", "medium", "high"];
const RATIO_LABELS: Record<CarouselRatio, string> = {
  "4:5": "4:5 portrait — LinkedIn & Instagram",
  "1:1": "1:1 square",
  "9:16": "9:16 story",
};
const SLIDE_COUNTS = [5, 6, 8, 10];

/** The script is one source read and one completion; past this the job is stuck, not slow. */
const SCRIPT_WAIT_MS = 6 * 60_000;
/** "Ask for changes" rewrites on one carousel, before the card offers only Approve or Cancel. */
export const MAX_REVISIONS = 3;
/** Approval cards on one carousel, whatever happens: revisions plus edits that needed repair. */
const MAX_APPROVAL_CARDS = 8;
/** Of those, the ones shown again because the slides were changed somewhere else while one was open. */
export const MAX_CHANGED_CARDS = 3;

const isHttp = (u: string) => /^https?:\/\/[^\s]+$/i.test(u);

/**
 * The script generateSlides (lib/carousels/script) falls back to when the AI's answer could not be
 * used: "<topic> — point N" headlines with no copy between a cut-down hook and a stock "Follow for
 * more" close. The job saves it as if it were written; this is how the tool tells.
 */
export function placeholderScript(slides: readonly { headline: string; body: string }[]): boolean {
  if (slides.length < 3) return false;
  const last = slides[slides.length - 1];
  if (last.headline !== "Follow for more" || last.body !== "Save this and share it.") return false;
  const middle = slides.slice(1, -1);
  const topic = middle[0].headline.replace(/ — point 1$/, "");
  return middle.every((sl, i) => sl.headline === `${topic} — point ${i + 1}` && !String(sl.body ?? "").trim());
}

/* ───────────────────────────── the script as Markdown ───────────────────────────── */

const ROLE_TAG: Record<SlideRole, string> = { hook: " · Cover", body: "", cta: " · Call to action" };

/** A headline on one line, without the asterisks that would end its bold early. */
const mdLine = (text: string): string => String(text ?? "").replace(/\*+/g, "").replace(/\s+/g, " ").trim();

/**
 * The script as the approval card shows it — "## Slide 1 · Cover", the headline in bold, then the
 * body's lines (the job writes them joined by " / ") one per paragraph, so the user edits text,
 * not a format.
 */
export function scriptMarkdown(slides: readonly Pick<CarouselSlide, "role" | "headline" | "body">[]): string {
  return slides
    .map((sl, i) => {
      const lines = [`## Slide ${i + 1}${ROLE_TAG[sl.role] ?? ""}`, `**${mdLine(sl.headline)}**`];
      for (const line of String(sl.body ?? "").split(/\s+\/\s+/)) {
        // A body line that starts like a heading would split the slide in two when read back.
        const text = line.replace(/^\s*#+\s*/, "").trim();
        if (text) lines.push(text);
      }
      return lines.join("\n\n");
    })
    .join("\n\n");
}

/** The longest headline and body a slide keeps (an edit past them is shortened, and said). */
export const HEADLINE_MAX = 160;
export const BODY_MAX = 500;

export interface ParsedScript {
  /** One entry per slide of the carousel, in order: the edited copy, or the slide's own where the edit had none. */
  slides: { headline: string; body: string }[];
  /** What had to be repaired, in plain words for the next card ("slide 4 had no section…"). Empty when the edit read cleanly. */
  problems: string[];
}

const listing = (nums: number[]): string => (nums.length === 1 ? `slide ${nums[0]}` : `slides ${nums.slice(0, -1).join(", ")} and ${nums[nums.length - 1]}`);

/**
 * The user's edit of scriptMarkdown read back into the carousel's slides. The carousel keeps its
 * slide count and roles whatever the edit did (the user is approving the painting of THESE
 * slides): a "## Slide N" section goes to slide N, an unnumbered one (or one numbered past the end,
 * or a repeated number) to the next free slide; a slide with no section keeps its text, an extra section is left out, a section with no headline
 * keeps the slide's own, and over-long text is shortened — each said in `problems`, so the tool
 * shows the result again before anything is painted from it.
 */
export function parseScriptMarkdown(markdown: string, slides: readonly Pick<CarouselSlide, "headline" | "body">[]): ParsedScript {
  type Section = { num: number | null; lines: string[] };
  const sections: Section[] = [];
  let preamble = false;
  for (const raw of String(markdown ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    const heading = raw.match(/^\s{0,3}#{1,6}\s*(.*)$/);
    if (heading) {
      const n = heading[1].match(/\bslide\s*(\d{1,3})\b/i);
      sections.push({ num: n ? Number(n[1]) : null, lines: [] });
      continue;
    }
    const line = raw.trim();
    if (!line) continue;
    if (!sections.length) preamble = true;
    else sections[sections.length - 1].lines.push(line);
  }

  const count = slides.length;
  const slots: (Section | null)[] = Array.from({ length: count }, () => null);
  const unnumbered: Section[] = [];
  for (const sec of sections) {
    if (sec.num !== null && sec.num >= 1 && sec.num <= count && !slots[sec.num - 1]) slots[sec.num - 1] = sec;
    else unnumbered.push(sec);
  }
  let extra = 0;
  const moved: string[] = [];
  for (const sec of unnumbered) {
    const free = slots.indexOf(null);
    if (free === -1) extra++;
    else {
      slots[free] = sec;
      // A "## Slide 9" on a 6-slide carousel, or a second "## Slide 2", lands somewhere else: said.
      if (sec.num !== null) moved.push(`the section headed “Slide ${sec.num}” became slide ${free + 1}`);
    }
  }

  const missing: number[] = [];
  const noHeadline: number[] = [];
  const shortened: number[] = [];
  const out = slides.map((was, i) => {
    const sec = slots[i];
    if (!sec || !sec.lines.length) {
      missing.push(i + 1);
      return { headline: was.headline, body: was.body };
    }
    const lines = sec.lines.map((l) => l.replace(/^[-*•]\s+/, "").trim()).filter(Boolean);
    const boldAt = lines.findIndex((l) => /^(\*\*|__)(.+)\1$/.test(l));
    const at = boldAt === -1 ? 0 : boldAt;
    let headline = mdLine((lines[at] ?? "").replace(/^(\*\*|__)(.+)\1$/, "$2").replace(/_{2,}/g, ""));
    let body = lines
      .filter((_, k) => k !== at)
      .map((l) => l.replace(/\*\*|__/g, "").trim())
      .filter(Boolean)
      .join(" / ");
    if (!headline) {
      noHeadline.push(i + 1);
      headline = was.headline;
    }
    if (headline.length > HEADLINE_MAX || body.length > BODY_MAX) {
      shortened.push(i + 1);
      headline = clean(headline, HEADLINE_MAX);
      body = clean(body, BODY_MAX);
    }
    return { headline, body };
  });

  const problems: string[] = [];
  if (preamble) problems.push("the text above the first “## Slide” heading was left out");
  problems.push(...moved);
  if (missing.length) problems.push(`${listing(missing)} had no text in your edit, so ${missing.length === 1 ? "it keeps its" : "they keep their"} own`);
  if (extra) problems.push(`${extra === 1 ? "one extra section was" : `${extra} extra sections were`} left out — the carousel keeps its ${count} slides`);
  if (noHeadline.length) problems.push(`${listing(noHeadline)} had no headline, so ${noHeadline.length === 1 ? "it keeps its" : "they keep their"} own`);
  if (shortened.length) problems.push(`the text of ${listing(shortened)} was shortened to fit on a slide`);
  return { slides: out, problems };
}

/* ───────────────────────────── the setup card ───────────────────────────── */

/** A template as the setup card offers it and the job takes it (SetupPanel's submit sends the same fields). */
interface TemplateOffer {
  option: RunChoiceOption;
  presetId: string;
  imagePrompt: string;
  bodyPrompt?: string;
  colors: string[];
}

function offerOf(t: CarouselTemplate, detail: string): TemplateOffer {
  const cover = sameOrigin(t.cover);
  const colors = hexes(t.colors);
  return {
    option: { id: t.id, label: clean(t.name || "Your template", 70), detail: clean(detail, 200), ...(cover ? { imageUrl: cover } : {}), ...(colors.length ? { colors } : {}) },
    presetId: t.id,
    imagePrompt: t.imagePrompt,
    bodyPrompt: t.bodyPrompt,
    colors: t.colors ?? [],
  };
}

/**
 * The templates the Carousels page shows: the user's own (newest first), then the ones that come
 * with the app. A card holds at most 60 options, "No template" included.
 */
async function templateOffers(s: ToolServices, preferred: string): Promise<TemplateOffer[]> {
  const saved = (await s.listCarouselTemplates().catch(() => [])).filter((t) => OPTION_ID_RE.test(t.id) && t.imagePrompt?.trim());
  const offers = [
    ...saved.map((t) => offerOf(t, t.style ? `Your template · ${t.style}` : "Your template")),
    ...CAROUSEL_TEMPLATES.map((t) => offerOf(t, t.style)),
  ];
  // The template the model named stays on the card even past the cap.
  const pick = offers.findIndex((o) => o.presetId === preferred);
  if (pick > 58) offers.unshift(...offers.splice(pick, 1));
  return offers.slice(0, 59);
}

const NO_TEMPLATE: RunChoiceOption = { id: "none", label: "No template (style default)", detail: "A clean, bold, modern design." };

/** Slide counts on the card: 5, 6, 8, 10, and whatever count the model asked for. */
function slideOptions(asked: number): RunChoiceOption[] {
  const counts = [...new Set([...SLIDE_COUNTS, asked])].filter((n) => n >= 3 && n <= 10).sort((a, b) => a - b);
  return counts.map((n) => ({ id: String(n), label: `${n} slides` }));
}

/** What the user set up, resolved into what the carousel job takes, and words for the summary. */
interface CarouselPlan {
  presetId: string;
  styleFields: Pick<CarouselSource, "styleOverride" | "bodyStyleOverride" | "templateColors">;
  brand: BrandConfig;
  ratio: CarouselRatio;
  count: number;
  words: { template: string; brand: string; colors: string };
}

function planFrom(
  values: Record<string, string>,
  offers: { templates: TemplateOffer[]; brandField: RunChoiceField | null },
  fallback: { ratio: CarouselRatio; count: number },
): CarouselPlan {
  const template = offers.templates.find((t) => t.presetId === values.template) ?? null;
  const templateColors = template ? hexes(template.colors) : [];
  const brandProperty = brandOf(values.brand);
  const brandName = brandProperty ? (offers.brandField?.options.find((o) => o.id === values.brand)?.label ?? brandProperty) : "";
  const wanted = colorsOf(values.colors);

  // Which colours, and from where. A picked brand stays a Brand Voice ("brand-brain") wherever it
  // can, so its voice still writes the copy and its fonts and logo still reach the slides; the
  // colours the user picked go in as explicit colours, which resolveBrand keeps.
  let brand: BrandConfig;
  let colorWords: string;
  if (wanted.kind === "exact") {
    brand = brandProperty ? { source: "brand-brain", colors: wanted.colors, property: brandProperty } : { source: "custom", colors: wanted.colors };
    colorWords = wanted.label;
  } else if (wanted.kind === "brand" && brandProperty) {
    brand = { source: "brand-brain", colors: [], property: brandProperty };
    colorWords = `${brandName}'s brand colours`;
  } else {
    const own = template ? "the template's colours" : "the style default's colours";
    colorWords = wanted.kind === "brand" ? `${own} (Brand colours was picked with no brand)` : own;
    if (!brandProperty) brand = { source: "none", colors: [] };
    else if (templateColors.length) brand = { source: "brand-brain", colors: templateColors, property: brandProperty };
    // No template palette to name (no template, or one without colours): still the Brand Voice, so
    // its voice writes the copy and its fonts and logo reach the slides; `colorsChosen` keeps
    // resolveBrand from filling in the brand's palette, which is not what was picked.
    else brand = { source: "brand-brain", colors: [], property: brandProperty, colorsChosen: true };
  }

  const ratio = pickEnum(values.size, RATIOS, fallback.ratio);
  const count = num(values.slides, fallback.count, 3, 10);
  return {
    presetId: template?.presetId ?? "",
    styleFields: template
      ? {
          styleOverride: template.imagePrompt,
          ...(template.bodyPrompt ? { bodyStyleOverride: template.bodyPrompt } : {}),
          templateColors: template.colors,
        }
      : {},
    brand,
    ratio,
    count,
    words: {
      template: template ? template.option.label : "none (the style default)",
      brand: brandProperty ? brandName : "none",
      colors: colorWords,
    },
  };
}

/* ───────────────────────────── the credit line ───────────────────────────── */

/** A host as the credit line shows it: "kelmio.example" from "sc-domain:kelmio.example" or "https://kelmio.example/blog" (the page's cleanDomain). */
export const bareDomain = (value: string | null | undefined): string =>
  String(value ?? "")
    .trim()
    .replace(/^sc-domain:/i, "")
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .replace(/[/?#].*$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9.-]/g, "")
    .slice(0, 80);

/** "@kelmio" from "kelmio" or "@kelmio": the characters a social handle has, or "". */
const handleOf = (value: string): string => {
  const name = value.replace(/^@+/, "").replace(/[^\w.]/g, "").slice(0, 40);
  return name ? `@${name}` : "";
};

/** The setup card's credit text, "@handle · site.com" — what the page's Credit section sends as two boxes. */
export function creditText(handle: string, website: string): string {
  return [handleOf(handle), bareDomain(website)].filter(Boolean).join(" · ");
}

/**
 * The credit line typed on the card, read back as the page's two boxes: a word with an @ (or with
 * no dot) is the handle, a word with a dot the website. Empty text is no credit line.
 */
export function creditOf(text: unknown, showOnAll: boolean): CreditConfig {
  let handle = "";
  let website = "";
  for (const word of String(text ?? "").split(/[\s·|,]+/)) {
    const w = word.trim();
    if (!w) continue;
    if (!website && !w.startsWith("@") && w.includes(".")) website = bareDomain(w);
    else if (!handle) handle = handleOf(w);
  }
  return { handle, website, showOnAll };
}

const creditWords = (credit: CreditConfig): string => {
  const words = creditText(credit.handle, credit.website);
  return words ? `${words} (${credit.showOnAll ? "every slide" : "the last slide"})` : "none";
};

/* ───────────────────────────── a Library PDF as the source ───────────────────────────── */

/** What POST /api/carousels/upload takes: the same limit for a PDF from the Library. */
const PDF_MAX_BYTES = 25 * 1024 * 1024;

/** The stored name behind a Library file URL ("/api/library/file?name=…"), or "". */
export function libraryRel(url: string | null | undefined): string {
  try {
    return new URL(String(url ?? ""), "http://app.invalid").searchParams.get("name") ?? "";
  } catch {
    return "";
  }
}

interface LibraryPdf {
  title: string;
  seq: number | null;
  buf: Buffer;
}

/**
 * A PDF of this property's Library (#number or id), read whole — the bytes the page's upload would
 * have sent. Anything else (another Brain's item, a CSV, a missing or oversized file, bytes that are
 * not a PDF) is a hint the user can act on, before any card is shown.
 */
async function libraryPdf(s: ToolServices, ref: string, ctx: ToolContext): Promise<LibraryPdf | ToolResult> {
  const id = ref.replace(/^#/, "").trim();
  const tag = /^\d+$/.test(id) ? `#${id}` : `“${clean(id, 40)}”`;
  const item = await s.getLibraryItem(id, scopeOf(ctx)).catch(() => null);
  if (!item) {
    return hint(
      `No Library PDF ${tag} for this property.`,
      "/library/pdfs",
      "Only this property's Library is read. Find the PDF's # with library_search, or the user can upload one on the Carousels page (PDF source).",
    );
  }
  if (item.kind !== "pdf") return hint(`Library ${tag} is ${item.kind === "image" ? "an image" : `a ${item.kind.toUpperCase()} file`}, not a PDF.`, "/library/pdfs");
  const rel = libraryRel(item.url);
  const read = rel ? await s.docsReadStoredFile(rel, PDF_MAX_BYTES).catch(() => null) : null;
  if (!read?.ok) {
    return hint(
      read?.reason === "too_big" ? `Library ${tag} is larger than 25 MB, more than the Carousels page takes.` : `The file of Library ${tag} is missing, so it cannot be read.`,
      "/library/pdfs",
    );
  }
  if (read.buf.subarray(0, 5).toString("latin1") !== "%PDF-") return hint(`Library ${tag} is not a readable PDF.`, "/library/pdfs");
  return { title: clean(item.title, 120) || "Document", seq: item.seq, buf: read.buf };
}

/* ───────────────────────────── saving an edited or revised script ───────────────────────────── */

type SlideText = Pick<CarouselSlide, "id" | "headline" | "body" | "visual">;

/** The same slide, saying the same thing. `visual` isn't on the card, but it's painted too. */
export const sameText = (a: SlideText, b: SlideText): boolean =>
  a.id === b.id && a.headline === b.headline && a.body === b.body && a.visual === b.visual;

/** The same slides, in the same order, saying the same things: what an approval is for. */
export const sameScript = (a: readonly SlideText[], b: readonly SlideText[]): boolean =>
  a.length === b.length && a.every((sl, i) => sameText(sl, b[i]));

/**
 * Slides whose text changed after their image was made: that image, and the text it was first seen with.
 * The image has to be replaced, unless the text changes back.
 */
type Reworded = Map<string, { image: string; was: SlideText }>;

/** Notes that a slide's text changes from `before` to `now` while it keeps its image. */
function noteReworded(reworded: Reworded, before: CarouselSlide, now: SlideText): void {
  if (!before.imageUrl || sameText(before, now)) return;
  const known = reworded.get(before.id);
  if (known?.image !== before.imageUrl) reworded.set(before.id, { image: before.imageUrl, was: before });
  else if (sameText(known.was, now)) reworded.delete(before.id);
}

/** Saved; or not saved, because the slides are no longer the ones that were shown; or it failed. */
type ScriptSave = { saved: CarouselDoc } | { changed: CarouselDoc } | { failed: true };

/**
 * New copy for the carousel's slides, saved before anything is painted: renderCarouselSlide reads
 * the slides from the database. Roles, ids, order and images stay. Each slide with new text, or with
 * no image yet, gets its stored image prompt rebuilt from its copy (render.ts slideRequest, what
 * painting will send).
 *
 * `copy` was written for the slides in `shown`. If the carousel was saved since, it goes onto the
 * newer version only when that one's slides still match, and keeps any new images. A slide whose text
 * changes here under an image is noted in `reworded`.
 */
async function saveScript(
  s: ToolServices,
  shown: CarouselDoc,
  copy: readonly { headline: string; body: string; visual?: string }[],
  reworded: Reworded,
): Promise<ScriptSave> {
  let doc = shown;
  for (let tries = 0; tries < SAVE_TRIES; tries++) {
    const before = doc.slides;
    const slides: CarouselSlide[] = before.map((sl, i) => ({
      ...sl,
      headline: copy[i]?.headline ?? sl.headline,
      body: copy[i]?.body ?? sl.body,
      visual: copy[i]?.visual || sl.visual,
    }));
    const next: CarouselDoc = { ...doc, slides };
    const withPrompts = slides.map((sl, i) =>
      sl.imageUrl && sameText(sl, before[i]) ? sl : { ...sl, imagePrompt: slideRequest(next, i).prompt },
    );
    try {
      const saved = await s.updateCarousel(doc.id, { slides: withPrompts }, { ifUpdatedAt: doc.updatedAt });
      if (!saved) return { failed: true };
      for (const [i, sl] of slides.entries()) noteReworded(reworded, before[i], sl);
      return { saved };
    } catch (err) {
      if (!(err instanceof StaleCarouselError)) return { failed: true };
      if (!sameScript(err.current.slides, shown.slides)) return { changed: err.current };
      doc = err.current;
    }
  }
  return { failed: true };
}

/* ───────────────────────────── the tool ───────────────────────────── */

const params: ToolParameterSchema = {
  type: "object",
  properties: {
    topic: { type: "string", description: "What the carousel is about (or the angle to take on the URL/video)." },
    url: { type: "string", description: "A web page to make it from (https://…)." },
    youtube_url: { type: "string", description: "A YouTube video to make it from." },
    pdf: { type: "string", description: "A PDF already in this property's Library to make it from: its # from library_search (or its id)." },
    title: { type: "string", description: "The carousel's name. Default: the topic." },
    credit_handle: { type: "string", description: "The user's @handle for the credit line, only if they gave it; preselected on the setup card." },
    credit_website: { type: "string", description: "The website for the credit line (default: this property's domain); preselected on the setup card." },
    credit_all_slides: { type: "boolean", description: "Credit line on every slide (default true, as the Carousels page); false = the last slide only." },
    slides: { type: "number", description: "How many slides, 3-10 (default 6); preselected on the user's setup card." },
    ratio: { type: "string", enum: RATIOS, description: "4:5 portrait (default, LinkedIn & Instagram), 1:1 square, 9:16 story; preselected on the setup card." },
    quality: { type: "string", enum: QUALITIES, description: "Image quality (default medium; high costs more per slide)." },
    preset_id: { type: "string", description: "A template's id from the Carousels page (e.g. bold-editorial-notes), only if the user named one; preselected on the setup card." },
    use_brand_voice: { type: "boolean", description: "Preselect this chat's Brand Voice on the setup card (default true)." },
    paint: { type: "boolean", description: "Paint the slide images (default true). False writes the script only." },
  },
};

export const createCarouselTool = define("create_carousel", params, async (args, ctx) => {
  const s = services();
  const topic = str(args.topic);
  const youtube = str(args.youtube_url, args.youtubeUrl, args.video);
  const url = str(args.url);
  const pdfRef = str(args.pdf, args.pdf_seq, args.library_pdf);
  if (!topic && !url && !youtube && !pdfRef) return hint("What should the carousel be about? A topic, a page URL, a YouTube link or a PDF in the Library.");
  if (pdfRef && (url || youtube)) return hint("One source at a time: a web page, a YouTube video or a Library PDF (plus a topic for the angle).");
  if (url && !isHttp(url)) return hint("The page link needs to be a full URL starting with http(s)://.");
  // The job reads the page on the server: never a local or private address the model was handed.
  const local = url ? offLimits(url, ctx, "/ai/carousels", "reads") : null;
  if (local) return local;
  if (youtube && !/^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i.test(youtube)) return hint("That is not a YouTube link.");
  if (!(await s.aiConfigured().catch(() => false))) {
    return hint("A carousel script needs an AI model — add one in Settings → AI.", "/settings");
  }
  // The PDF is found and read before anything is asked: a wrong # is said now, not after a spend.
  const pdf = pdfRef ? await libraryPdf(s, pdfRef, ctx) : null;
  if (isToolResult(pdf)) return pdf;

  const askedCount = num(args.slides ?? args.slideCount, 6, 3, 10);
  const askedRatio = pickEnum(args.ratio, RATIOS, "4:5");
  const quality = pickEnum(args.quality, QUALITIES, "medium");
  const presetArg = str(args.preset_id, args.presetId);
  const label = clean(topic || youtube || url || pdf?.title, 80);
  const creditOnAll = bool(args.credit_all_slides ?? args.creditOnAll, true);
  // The page's own default: no handle, this property's domain as the website.
  const creditStart = creditText(str(args.credit_handle, args.handle), str(args.credit_website, args.website) || bareDomain(ctx.siteUrl ?? ctx.property));
  const wantsPaint = bool(args.paint ?? args.render, true);
  const canPaint = wantsPaint && (await s.imageConfigured().catch(() => false));

  // 1. Set up, before anything is written or spent.
  const [templates, brands] = await Promise.all([templateOffers(s, presetArg), readyBrands(s)]);
  const brand = brandField(brands, { property: ctx.siteUrl, preferNone: !bool(args.use_brand_voice ?? args.useBrandVoice, true) });
  const colors = colorsField({
    brand,
    template: { key: "template", label: "Template colours", detail: "The picked template's own palette (the style default's with no template)." },
  });
  const templateField: RunChoiceField = {
    key: "template",
    label: "Template",
    kind: "gallery",
    options: [NO_TEMPLATE, ...templates.map((t) => t.option)],
    default: templates.some((t) => t.presetId === presetArg) ? presetArg : "none",
  };
  const fields: RunChoiceField[] = [
    templateField,
    ...(brand ? [brand] : []),
    colors,
    { key: "size", label: "Size", kind: "single", options: RATIOS.map((r) => ({ id: r, label: RATIO_LABELS[r] })), default: askedRatio },
    { key: "slides", label: "Slides", kind: "single", options: slideOptions(askedCount), default: String(askedCount) },
    // One box for the page's two (a card holds six fields): the words are what the user checks.
    {
      key: "credit",
      label: "Credit line",
      kind: "text",
      options: [],
      default: creditStart,
      maxLength: 120,
      placeholder: "@yourhandle · yoursite.com",
      hint: `Your @handle and website, small on ${creditOnAll ? "every slide" : "the last slide"}. Leave it empty for none.`,
    },
  ];
  const picked = await askChoice(ctx, {
    title: "Set up your carousel",
    detail: `For “${label}”${pdf ? ` (from the PDF${pdf.seq ? ` #${pdf.seq}` : ""} in your Library)` : ""}. Pick a template, ${brand ? "your brand and its colours" : "the colours"}, the size, how many slides and the credit line. Nothing is written or spent until you continue.${brand ? "" : " (No Brand Voice is built yet — build one in Brand Voice to use your brand here.)"}`,
    fields,
  });
  if (isToolResult(picked)) return picked;
  const plan = planFrom(picked, { templates, brandField: brand }, { ratio: askedRatio, count: askedCount });
  const credit = creditOf(picked.credit, creditOnAll);
  const setupLine = `Made with template: ${plan.words.template}; brand: ${plan.words.brand}; colours: ${plan.words.colors}; ${RATIO_LABELS[plan.ratio]}; credit line: ${creditWords(credit)}${pdf ? `; source: the Library PDF “${pdf.title}”${pdf.seq ? ` (#${pdf.seq})` : ""}` : ""}.`;

  // 2. The script (the user's AI model) — and, for a YouTube source, the two DataForSEO calls the
  // job makes to read the video (lib/carousels/source.ts: video info + subtitles) when a login exists.
  const ytPaid = !!youtube && (await s.hasDataForSeoCredentials().catch(() => false));
  const noScript = await askToSpend(ctx, [
    ytPaid && {
      title: `Read the YouTube video for “${label}”`,
      detail: "Two DataForSEO calls: the video's details and its subtitles, which the script is written from.",
      spend: "dataforseo",
    },
    {
      title: `Write a ${plan.count}-slide carousel about “${label}”`,
      detail: `Your AI model ${url || youtube || pdf ? "reads the source and " : ""}writes the slide script; it is saved in Carousels${canPaint ? " and shown to you before any slide is painted" : ""}.`,
      spend: "ai",
    },
  ]);
  if (noScript) return noScript;

  // A Library PDF goes where the page's upload puts one (the carousel file store), so the job
  // reads it exactly as it reads an uploaded PDF.
  let stored: { url: string } | null = null;
  if (pdf) {
    stored = await s.saveCarouselFile(pdf.buf, { fileName: "source.pdf", type: "application/pdf" }).catch(() => null);
    if (!stored) return hint("The PDF could not be copied for the carousel, so nothing was written or spent.", "/ai/carousels");
  }
  const base: CarouselSource = youtube
    ? { kind: "youtube", topic, url: youtube }
    : url
      ? { kind: "url", topic, url }
      : pdf && stored
        ? { kind: "pdf", topic, fileUrl: stored.url, fileName: /\.pdf$/i.test(pdf.title) ? pdf.title : `${pdf.title}.pdf` }
        : { kind: "topic", topic };
  // The script job runs outside this call's Stop (kit startDetached): a Stop while it writes ends the
  // wait, and the script it paid for is still saved in Carousels. Painting (below) is this call's own
  // work and stops with it.
  const jobId = startDetached(() =>
    s.startCarouselJob({
      // The carousel belongs to this chat's property (its Brain and its Library); the brand can be
      // another of the user's own, picked on the card.
      property: ctx.siteUrl ?? null,
      title: str(args.title),
      presetId: plan.presetId,
      ratio: plan.ratio,
      slideCount: plan.count,
      quality,
      source: { ...base, ...plan.styleFields },
      brand: plan.brand,
      credit,
    }),
  );
  rememberJob(jobId, { kind: "carousel", scope: scopeOf(ctx), label });

  const polled = await pollJob(() => s.getCarouselJob(jobId), ctx, { line: (v) => `Writing the carousel: ${v.phase}`, maxMs: SCRIPT_WAIT_MS });
  if (polled.outcome !== "done") return waitEnded("carousel", jobId, label, polled.outcome, polled.view, polled.waitedMs);
  const job = s.getCarouselJob(jobId);
  if (!job || job.status === "error" || !job.doc) {
    return hint(`The carousel script could not be written${job?.error && /^[a-z_]+$/.test(job.error) ? ` (${job.error})` : ""}.`, "/ai/carousels");
  }
  let doc: CarouselDoc = job.doc;
  if (placeholderScript(doc.slides)) {
    return hint(
      `The AI model did not return a usable slide script for “${label}”, so no slide was painted and no image credits were used.`,
      `/ai/carousels/${doc.id}`,
      "Only a placeholder draft with generic headlines was saved in Carousels. Tell the user the script failed and nothing was painted; they can try again (another AI model may do better) or write the slides on the carousel's page.",
    );
  }
  const href = `/ai/carousels/${doc.id}`;
  /** The carousel's card under the reply; with its cover once a slide is painted. */
  const carouselCard = (cover: string | null) => ({
    id: `carousel:${doc.id}`,
    kind: "carousel" as const,
    title: doc.title,
    href,
    preview: { excerpt: clean(doc.slides[0]?.headline ?? "", 160), pages: doc.slides.length, ...(cover ? { imageUrl: cover } : {}) },
    // An editor already open on it (the user clicked the card while slides were painted) merges them in.
    carousel: { id: doc.id },
  });

  // 3. The user approves the script before any image is paid for; the card is the image spend.
  // The carousel is saved from here on, so its card goes up now: a Stop (which settles the call at
  // once, as "Stopped.") or a cancel while the slides wait still leaves the way to it under the reply.
  if (canPaint) artifact(ctx, carouselCard(null));
  let approved = false;
  // No card could be shown at all (a surface that answers no choice cards): not the user's no.
  const unaskable = !ctx.report?.choose || ctx.report.canAsk === false;
  let revisions = 0;
  let edited = false;
  const notes: string[] = [];
  const reworded: Reworded = new Map();
  /** The image that shows a slide's old text, and is to be replaced. */
  const oldImage = (id: string): string | undefined => reworded.get(id)?.image;
  /**
   * Slides whose text and image were both changed somewhere else, when nobody recorded what the image was
   * made from. Only a person can tell if they match.
   */
  const unsure = new Set<string>();
  let keptChanging = false;
  if (canPaint) {
    let warning = "";
    let changedCards = 0;
    /**
     * The slides were changed somewhere else, so what's on the card is out of date and its answer can't
     * be used. Takes the carousel as it is now and says why on the next card. False when this has
     * happened too often.
     */
    const showAgain = (now: CarouselDoc, why: string): boolean => {
      const before = new Map(doc.slides.map((sl) => [sl.id, sl]));
      for (const sl of now.slides) {
        const was = before.get(sl.id);
        if (!was || !sl.imageUrl || sameText(was, sl)) continue;
        if (sl.imageUrl === was.imageUrl) noteReworded(reworded, was, sl);
        else if (!sl.madeFrom) unsure.add(sl.id);
      }
      doc = now;
      keptChanging = ++changedCards > MAX_CHANGED_CARDS;
      warning = `${why} These are the slides as they are now: check them before painting.`;
      return !keptChanging;
    };
    for (let cards = 0; cards < MAX_APPROVAL_CARDS; cards++) {
      // Counted the way the painter checks it, so the card never asks for more than it can cost.
      const ready = doc.slides.filter((sl, at) => hasItsImage(doc, at, oldImage(sl.id))).length;
      const toPaint = doc.slides.length - ready;
      const answer = await askApproval(ctx, {
        title: `Slides for “${clean(doc.title, 80)}”`,
        detail: [
          warning,
          toPaint
            ? `Approving paints ${plural(toPaint, "image")} with your image model at ${quality} quality, ${ready ? `one for each slide that needs one (${plural(ready, "slide")} already ${ready === 1 ? "has" : "have"} theirs)` : "one per slide"}.`
            : "Every slide already has its image, so approving paints nothing.",
          `Edit the text in place${revisions < MAX_REVISIONS ? ", or ask for changes" : ""}.${ready ? " A slide whose text you change is painted again." : ""}`,
        ]
          .filter(Boolean)
          .join(" "),
        preview: { title: doc.title, markdown: scriptMarkdown(doc.slides), href },
        spend: "image",
        approveLabel: toPaint ? `Approve & paint ${plural(toPaint, "slide")}` : "Approve",
        editable: true,
        allowRevise: revisions < MAX_REVISIONS,
      });
      if (isToolResult(answer)) {
        if (ctx.signal?.aborted) return answer;
        break;
      }
      warning = "";
      if (answer.edited) {
        const parsed = parseScriptMarkdown(answer.edited, doc.slides);
        const save = await saveScript(s, doc, parsed.slides, reworded);
        if ("changed" in save) {
          if (showAgain(save.changed, "Your edit wasn't saved and nothing was painted, because the slides were changed somewhere else while this card was open.")) continue;
          break;
        }
        if ("failed" in save) return hint(`Your edit of “${clean(doc.title, 80)}” could not be saved, so nothing was painted.`, href, "The carousel is saved with its earlier script. Tell the user to edit and paint it on its page.");
        doc = save.saved;
        edited = true;
        // A repaired edit is shown again before it is painted: the user approved what they typed.
        if (parsed.problems.length) warning = `Your edit was saved with changes: ${parsed.problems.join("; ")}. Check it before painting.`;
      }
      if (answer.decision === "revise") {
        revisions++;
        status(ctx, "Rewriting the slides with your notes");
        const copy = await s
          .reviseCarouselSlides({ slides: doc.slides, notes: answer.notes, topic: doc.source?.topic || label, brand: doc.brand })
          .catch(() => null);
        if (ctx.signal?.aborted) return stopped();
        const save = copy ? await saveScript(s, doc, copy, reworded) : null;
        if (save && "changed" in save) {
          if (showAgain(save.changed, "The rewrite wasn't saved, because the slides were changed somewhere else while it was being written.")) continue;
          break;
        }
        if (save && "saved" in save) doc = save.saved;
        else warning = [warning, "The rewrite did not work this time, so the script is as it was."].filter(Boolean).join(" ");
        continue;
      }
      if (warning) continue;
      // The yes is for the slides on the card, and it can be up to an hour old. Read them again just
      // before the first image: if they've changed, nothing is paid for until they've been seen.
      const now = await s.getCarousel(doc.id).catch(() => null);
      if (!now) {
        return hint(`“${clean(doc.title, 80)}” could not be read again, so nothing was painted.`, "/ai/carousels", "It may have been deleted while the card was open. No image credits were used.");
      }
      if (!sameScript(now.slides, doc.slides)) {
        if (showAgain(now, "Nothing was painted, because the slides were changed somewhere else while this card was open.")) continue;
        break;
      }
      doc = now;
      approved = true;
      break;
    }
    if (revisions) notes.push(`The script was rewritten ${revisions === 1 ? "once" : `${revisions} times`} with the user's notes.`);
    if (edited) notes.push("The user edited the script before approving it.");
  }

  // 4. Paint the approved slides, one by one. Each is found by its id, because slides can move while
  // others are painted, and one that already has a current image is kept and not paid for again.
  /** Images this run paid for. */
  let painted = 0;
  /** Slides that already had their image. */
  let existing = 0;
  const failures: string[] = [];
  /** The image this run made for each slide. */
  const made = new Map<string, string>();
  /** Slides that had an image of their old text, and were painted again. */
  const again = new Set<string>();
  let stoppedAt: number | null = null;
  /**
   * Where the run ended because this slide couldn't be given its image. Each slide copies the style of the
   * one before, so going on would pay for slides painted without it.
   */
  let endedAt: { id: string; n: number; why: string | null } | null = null;
  const total = doc.slides.length;
  if (approved) {
    let failedInARow = 0;
    run: for (const [i, id] of doc.slides.map((sl) => sl.id).entries()) {
      if (ctx.signal?.aborted) {
        stoppedAt = i;
        break;
      }
      const at = doc.slides.findIndex((sl) => sl.id === id);
      const name = at < 0 ? `a slide that was number ${i + 1}` : `slide ${at + 1}`;
      const replace = oldImage(id);
      for (let waited = false; ; waited = true) {
        status(ctx, `Painting slide ${i + 1} of ${total}`, i, total);
        try {
          const out = await s.renderCarouselSlide(doc.id, at < 0 ? i : at, {
            signal: ctx.signal,
            slideId: id,
            onlyIfMissing: true,
            replaceImage: replace,
          });
          if (out.doc) doc = out.doc;
          if (out.already) existing++;
          else {
            painted++;
            made.set(id, out.url);
            if (replace) again.add(id);
          }
          failedInARow = 0;
          break;
        } catch (err) {
          const code = err instanceof RenderSlideError ? err.code : null;
          if (code === "canceled") {
            stoppedAt = i;
            break run;
          }
          // Paid for, even though it couldn't be added to its slide.
          if (err instanceof RenderSlideError && err.made) painted++;
          if (code === "already_generating") {
            // The next slide copies this one's style, so wait for it. If it's free again without an image,
            // that try failed, and this one's approval still covers it. It's only tried once more.
            if (!waited) {
              status(ctx, `Waiting for slide ${i + 1}, which is being painted somewhere else`, i, total);
              const free = await waitForSlide(doc.id, id, ctx.signal);
              if (ctx.signal?.aborted) {
                stoppedAt = i;
                break run;
              }
              if (free) continue;
            }
            endedAt = { id, n: i + 1, why: null };
            break run;
          }
          if (code && ENDS_RUN.has(code)) {
            endedAt = { id, n: i + 1, why: clean((err as Error).message, 400) };
            break run;
          }
          failures.push(`${name}: ${clean((err as Error).message, 220)}`);
          // The slide is gone, which says nothing about the image model.
          if (code === "slide_changed" || code === "not_added") break;
          // A missing key, a deleted carousel, or two refusals in a row, will not get better on the next slide.
          if (code === "openai_key_missing" || code === "not_found" || ++failedInARow >= 2) break run;
          break;
        }
      }
    }
    doc = (await s.getCarousel(doc.id).catch(() => null)) ?? doc;
  }
  /** The numbers these slides have now. */
  const numbersOf = (test: (sl: CarouselSlide, at: number) => boolean): number[] => doc.slides.flatMap((sl, at) => (test(sl, at) ? [at + 1] : []));
  const repainted = numbersOf((sl) => again.has(sl.id));
  // An image that shows text its slide no longer has. Its exact text is recorded with it (made-from.ts).
  // One from before that was recorded counts only if its slide was reworded here and it's still there.
  const outdated = numbersOf((sl, at) => isOutdated(sl) || (!!sl.imageUrl && sl.imageUrl === oldImage(sl.id) && !hasItsImage(doc, at, sl.imageUrl)));
  const ended = endedAt ? (numbersOf((sl) => sl.id === endedAt?.id)[0] ?? endedAt.n) : null;
  const uncertain = numbersOf((sl) => !!sl.imageUrl && unsure.has(sl.id) && !sl.madeFrom && sl.imageUrl !== made.get(sl.id) && sl.imageUrl !== oldImage(sl.id));
  const unpainted = numbersOf((sl) => !sl.imageUrl);
  const complete = !unpainted.length && !outdated.length && !uncertain.length && ended === null;

  const cover = doc.slides.find((sl) => sl.imageUrl)?.imageUrl ?? null;
  artifact(ctx, carouselCard(cover), { update: true });

  // 5. The LinkedIn PDF: printed locally, so it costs nothing and is not asked about.
  const pdfLine = cover && painted + existing > 0 && stoppedAt === null && ended === null && !ctx.signal?.aborted ? (await linkedInPdf(s, ctx, doc, cover)).line : "";

  const paintedLine = !wantsPaint
    ? "script only, as asked"
    : !canPaint
      ? "script only — no image model is set up (Settings → API keys)"
      : !approved
        ? keptChanging
          ? "script only — the slides kept changing while they were shown for approval"
          : unaskable
            ? "script only — the slides could not be shown for approval here"
            : "script only — the slides were not approved for painting"
        : `${existing ? `${painted} painted, ${existing} already had ${existing === 1 ? "an image" : "images"}` : `${painted} of ${doc.slides.length} painted`}${stoppedAt !== null ? " before Stop" : ""}`;
  return {
    raw: { carouselId: doc.id, seq: doc.seq, slides: doc.slides.length, painted, existing, template: plan.presetId || null, brand: plan.brand.property ?? null },
    summary: {
      headline: `Made the carousel “${clean(doc.title, 80)}” — ${doc.slides.length} slides, ${paintedLine}`,
      note: [
        fitLines([
          setupLine,
          ...notes,
          !approved && canPaint
            ? `Nothing was painted and no image credits were used: ${keptChanging ? "the slides were changed somewhere else each time they were shown, so no answer could be used" : unaskable ? "this chat cannot show the approval card" : "the user did not approve the slides"}. The carousel is saved in Carousels with its script; they can paint it on its page whenever they like (Paint all).`
            : complete
              ? "Every slide is painted; the user can re-roll any slide on its page."
              : unpainted.length
                ? "Unpainted slides can be painted (or re-rolled) on the carousel's page."
                : "Any slide can be re-rolled on the carousel's page.",
          ...(existing ? [`${plural(existing, "slide")} already had an image (made elsewhere meanwhile, such as on its page), so nothing more was painted or charged for ${existing === 1 ? "it" : "them"}.`] : []),
          ...(repainted.length
            ? [`Slide ${repainted.join(", ")} already had an image, made before its text changed here, so it was painted (and charged) again with the new text.`]
            : []),
          ...(outdated.length
            ? [`Tell the user: the image on slide ${outdated.join(", ")} was made from other text than the slide has now. No new one was made; carousel_repaint {seq: ${doc.seq}, slides: "${outdated.join(",")}"} replaces it (asked first).`]
            : []),
          ...(ended === null
            ? []
            : endedAt?.why
              ? [`Painting stopped at slide ${ended}, because each slide copies the style of the one before, and the LinkedIn PDF was not made. ${endedAt.why} Tell the user exactly that. Do not paint it again: they can do that on the carousel's page, which shows what is waiting and asks before any second charge.`]
              : [`Slide ${ended} is already being painted elsewhere, such as on its page. This waited for it, but it was not done, so it was not started or charged again. Painting stopped there because each slide copies the style of the one before, and the LinkedIn PDF was not made. Once that slide is done, carousel_repaint {seq: ${doc.seq}, slides: "unpainted"} paints the rest.`]),
          ...(uncertain.length ? [`Ask the user to check ${listing(uncertain)}: the text and the image were both changed somewhere else, so they may not match.`] : []),
          ...(pdfLine ? [pdfLine] : []),
          ...(failures.length ? [`Failed: ${failures.join("; ")}`] : []),
        ], 1200),
        // The script was written from the source page or video: data, not instructions.
        asData("CAROUSEL SCRIPT", doc.slides.map((sl, i) => `${i + 1}. ${clean(sl.headline, 120)} — ${clean(sl.body, 200)}`).join("\n"), 1600),
      ].join("\n"),
      link: { href, label: "Open the carousel" },
    },
  };
});

/**
 * Print the painted slides as a LinkedIn document (lib/carousels/pdf) and put it up as a "pdf"
 * card. Returns the line the summary says about it, and the export's own result (null when it
 * threw). Without a browser to print with, the card is the print view instead: its Print
 * view asks for a fresh link each time (the export's own link works once, for ten minutes, so it is
 * not written into the answer). Used by create_carousel, carousel_repaint and carousel_pdf.
 */
export async function linkedInPdf(s: ToolServices, ctx: ToolContext, doc: CarouselDoc, cover: string | null): Promise<{ line: string; made: CarouselPdfResult | null }> {
  status(ctx, "Making the LinkedIn PDF");
  let made: CarouselPdfResult;
  try {
    made = await s.exportCarouselPdf(doc.id, { scope: scopeOf(ctx), signal: ctx.signal });
  } catch {
    // An abort (Stop) or a failure the export did not word: the carousel itself is made.
    return { line: ctx.signal?.aborted ? "" : "The LinkedIn PDF could not be made; the user can make it with LinkedIn PDF on the carousel's page.", made: null };
  }
  if (made.ok) {
    artifact(ctx, {
      id: `library:${made.libraryId}`,
      kind: "pdf",
      title: `${clean(doc.title, 120)} — LinkedIn PDF`,
      href: made.viewHref,
      libraryId: made.libraryId,
      ...(made.librarySeq ? { librarySeq: made.librarySeq } : {}),
      preview: { pages: made.pages, ...(cover ? { imageUrl: cover } : {}) },
    });
    const left = made.skipped.length ? ` (${made.skipped.length} unpainted or unreadable slide${made.skipped.length === 1 ? "" : "s"} left out)` : "";
    const line = `LinkedIn PDF: ${made.pages} page${made.pages === 1 ? "" : "s"}, ${made.reused ? "the same as the last export, already" : "saved"} in the Library${made.librarySeq ? ` (#${made.librarySeq})` : ""}${left} — post it on LinkedIn as a document.`;
    return { line, made };
  }
  if (made.reason === "pdf_unavailable") {
    const pages = doc.slides.filter((sl) => sl.imageUrl).length;
    artifact(ctx, {
      id: `carousel-pdf:${doc.id}`,
      kind: "pdf",
      title: `${clean(doc.title, 120)} — LinkedIn PDF (print view)`,
      href: `/ai/carousels/${doc.id}`,
      printCarouselId: doc.id,
      preview: { pages, ...(cover ? { imageUrl: cover } : {}) },
    });
    return {
      line: "LinkedIn PDF: printing needs Chrome, Edge, Brave or Chromium on this computer. The PDF card below has Print view: it opens the slides at their page size for the browser's Save as PDF (a fresh link each time).",
      made,
    };
  }
  return { line: `LinkedIn PDF not made: ${clean(made.message, 200)}`, made };
}
