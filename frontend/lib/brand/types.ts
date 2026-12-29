/**
 * Brand Voice domain types.
 *
 * NAMING: users see this feature as "Brand Voice" (it was "Brand Brain" before there was a Brain
 * at /brain). The code and storage keep the original name —
 * `BrandBrain`, `buildBrandBrain`, the `brand_brains` table, the "brand-brain" carousel
 * source — because renaming them would break saved data, and `BrandVoice` below already
 * means the voice-rules part of a profile.
 *
 * A Brand Voice profile is everything RanknestAI knows about one GSC property's brand:
 * the palette / fonts / design tokens scraped off the live site, an LLM-authored
 * voice guide, the blocked-word list the content linter enforces, and the content
 * formats the writer uses. One row per property in `brand_brains` (see lib/brand/store).
 *
 * Pure types — safe to import anywhere.
 */

/** `empty` before a build, `building` while a job runs, then `ready` or `error`. */
export type BrandStatus = "empty" | "building" | "ready" | "error";

export interface BrandColor {
  /** Friendly name from the LLM pass ("Signal Orange"); empty until then. */
  name: string;
  hex: string;
  role: string;
}

export interface BrandGradient {
  name: string;
  value: string;
}

export interface BrandColors {
  brand: BrandColor[];
  neutrals: BrandColor[];
  semantic: BrandColor[];
  gradients: BrandGradient[];
  /** The 2–3 stop `linear-gradient(...)` built from the top brand colors. */
  signatureGradient?: string;
}

export type FontRole = "sans" | "body" | "mono";
export type FontSource = "google" | "self-hosted" | "system";

export interface BrandFontFamily {
  family: string;
  role: FontRole;
  /** Ready-to-paste CSS font stack. */
  stack: string;
  weights: number[];
  source: FontSource;
}

export interface BrandFonts {
  sans: string;
  mono?: string;
  families: BrandFontFamily[];
}

export interface DesignToken {
  name: string;
  value: string;
}

export interface BrandTokens {
  radii: DesignToken[];
  shadows: DesignToken[];
  spacing: DesignToken[];
  type: DesignToken[];
  /** Absent on the zip builder's fallback tokens, present on every capture. */
  baseFontPx?: number;
  defaultRadiusPx?: number;
}

export interface BrandVoice {
  summary: string;
  tone: string[];
  casing: string;
  sentenceShape: string;
  /** "you-first" | "we-first" | "neutral" — free text, the model picks. */
  person: string;
  emoji: string;
  do: string[];
  dont: string[];
  headlines: string[];
}

/** Where the extraction came from: the headless-browser sidecar, or a static HTML parse. */
export type ExtractionSource = "sidecar" | "fallback";

/** Raw payload from the crawl sidecar's POST /brand/extract (or the fallback parse). */
export interface SiteExtractRaw {
  url: string;
  finalUrl?: string;
  statusCode?: number;
  ok?: boolean;
  /** Why the page couldn't be read. */
  error?: string | null;
  source?: string;
  title?: string;
  description?: string;
  screenshot?: string | null;
  computed?: { body?: { size?: string } } & Record<string, unknown>;
  colorCounts?: { hex: string; count: number }[];
  fontFamilies?: string[];
  googleFontFamilies?: string[];
  fontFaces?: { family: string; weight?: number }[];
  radii?: string[];
  shadows?: string[];
  logoCandidates?: string[];
  faviconHref?: string | null;
  ogImage?: string | null;
  note?: string;
}

/** The normalised extraction we persist alongside the brain (minus the screenshot blob). */
export interface BrandExtraction {
  url: string;
  finalUrl?: string;
  title?: string;
  description?: string;
  ok: boolean;
  source: ExtractionSource;
  computed?: SiteExtractRaw["computed"];
  colorCounts?: { hex: string; count: number }[];
  fontFamilies?: string[];
  googleFonts?: string[];
  fontFaces?: { family: string; weight?: number }[];
  radii?: string[];
  shadows?: string[];
  logoCandidates?: string[];
  faviconHref?: string;
  ogImage?: string;
}

/** Everything lib/brand/capture pulls off one site in a single visit. */
export interface SiteCapture {
  extraction: BrandExtraction;
  colors: BrandColors;
  fonts: BrandFonts;
  tokens: BrandTokens;
  /** Base64 PNG from the sidecar (never a URL) — inlined as a data: URI on save. */
  screenshot: string | null;
  logoCandidates: string[];
  faviconHref: string | null;
  ogImage: string | null;
  title: string;
  description: string;
}

export type FormatSectionKind = "intro" | "h2" | "body" | "faq" | "cta";

export interface FormatSection {
  id: string;
  kind: FormatSectionKind;
  heading: string;
  guidance: string;
  minWords?: number;
}

export type ContentFormatType =
  | "blog"
  | "pricing"
  | "social_linkedin"
  | "social_x"
  | "social_instagram";

export interface ContentFormat {
  id: string;
  name: string;
  type: ContentFormatType;
  isSocial: boolean;
  constraints?: { maxChars?: number; notes?: string };
  sections: FormatSection[];
}

/** One `brand_brains` row, camel-cased. */
export interface BrandBrain {
  property: string;
  name: string;
  status: BrandStatus;
  /** Doubles as the error message when status is "error" (truncated to 300 chars). */
  oneLiner: string;
  voice: BrandVoice | null;
  colors: BrandColors | null;
  fonts: BrandFonts | null;
  tokens: BrandTokens | null;
  extraction: BrandExtraction | null;
  bannedWords: string[];
  customWords: string[];
  allowedWords: string[];
  logoUrl: string | null;
  faviconUrl: string | null;
  screenshotUrl: string | null;
  designMd: string | null;
  applyVoice: boolean;
  applyBanned: boolean;
  formats: ContentFormat[];
  builtAt: string | null;
  updatedAt: string | null;
}

/** Compact row for the brand picker / properties list. */
export interface BrandSummary {
  property: string;
  name: string;
  status: BrandStatus;
  oneLiner: string;
  /** Up to 5 brand hexes, for the little swatch strip. */
  swatch: string[];
  font: string | null;
  tone: string[];
  logoUrl: string | null;
  builtAt: string | null;
}

/** The slice every AI writing feature needs — only ever returned for a "ready" brain. */
export interface BrandContext {
  name: string;
  oneLiner: string;
  voice: BrandVoice | null;
  colors: BrandColors | null;
  fonts: BrandFonts | null;
  bannedWords: string[];
  customWords: string[];
  allowedWords: string[];
  applyVoice: boolean;
  applyBanned: boolean;
}

/** Fields /api/brand/update may change. Anything `undefined` is left alone. */
export interface BrandUpdate {
  name?: string;
  customWords?: string[];
  allowedWords?: string[];
  applyVoice?: boolean;
  applyBanned?: boolean;
  voice?: BrandVoice;
}

/** What saveBrain persists at the end of a successful build. */
export interface BrandBrainInput {
  property: string;
  name: string;
  oneLiner: string;
  voice: BrandVoice;
  colors: BrandColors;
  fonts: BrandFonts;
  tokens: BrandTokens;
  extraction: BrandExtraction;
  bannedWords: string[];
  logoUrl: string | null;
  faviconUrl: string | null;
  screenshotUrl: string | null;
  designMd: string;
}

/** The design-token view of a brain, used to emit CSS / the DS manifest / the zip. */
export interface BrandDesign {
  name: string;
  /** Two-letter CSS variable namespace derived from the name, e.g. `--ra-brand`. */
  prefix: string;
  colors: BrandColors;
  fonts: BrandFonts;
  tokens: BrandTokens;
}

export type TokenKind = "color" | "font" | "spacing" | "radius" | "shadow" | "other";

export interface CssVariable {
  name: string;
  value: string;
  kind: TokenKind;
}

export interface PreviewCard {
  path: string;
  group: string;
  name: string;
  subtitle: string;
  /** "700x180" — how the preview harness sizes the iframe. */
  viewport: string;
}

export interface DesignSystemManifest {
  namespace: string;
  source: string;
  globalCssPaths: string[];
  components: never[];
  startingPoints: never[];
  templates: never[];
  themes: never[];
  cards: PreviewCard[];
  tokens: { name: string; value: string; kind: TokenKind; definedIn: string }[];
  fonts: { family: string; role: FontRole; source: FontSource; stack: string }[];
  brandFonts: { family: string; status: "system" | "ok" }[];
}

/** Progress ticks emitted by buildBrandBrain (4 phases). */
export interface BrandBuildProgress {
  phase: string;
  done: number;
  total: number;
}

export interface BrandBuildResult {
  property: string;
  name: string;
  source: ExtractionSource;
  /** brand + neutral + semantic count. */
  colors: number;
  fonts: number;
  banned: number;
  hasScreenshot: boolean;
  tookMs: number;
}

export interface BrandJob {
  id: string;
  property: string;
  status: "running" | "done" | "error";
  phase: string;
  done: number;
  total: number;
  startedAt: number;
  finishedAt?: number;
  result?: BrandBuildResult;
  error?: string;
}

export interface LintMatch {
  word: string;
  /** The group label the word came from, "Structural tell", or "custom". */
  category: string;
  count: number;
}

export interface LintResult {
  matches: LintMatch[];
  total: number;
  wordCount: number;
  /** Hits per 1000 words, one decimal. */
  density: number;
}
