/**
 * Report branding: the user's own look for client PDF reports (Settings → Report branding).
 *
 * One kit per user, not per property: an agency sends every client the same letterhead. A
 * report picks where its look comes from when it is made (ReportBrandSource):
 *   "kit"   My brand      — this kit
 *   "site"  This site's   — the audited property's Brand Voice (its colours, logo and fonts)
 *   "plain" Plain         — neutral ink, the system font, no logo
 * Whatever the source, the authorship lines (prepared by, contact, footer) come from the kit:
 * they say who made the report, not whose brand it wears.
 *
 * Pure types, constants and validation: safe to import from client and server.
 */

export type ReportPageSize = "A4" | "Letter";
export const REPORT_PAGE_SIZES: readonly ReportPageSize[] = ["A4", "Letter"];
export const isReportPageSize = (v: unknown): v is ReportPageSize => v === "A4" || v === "Letter";

export type ReportBrandSource = "kit" | "site" | "plain";
export const REPORT_BRAND_SOURCES: readonly ReportBrandSource[] = ["kit", "site", "plain"];
export const isReportBrandSource = (v: unknown): v is ReportBrandSource => v === "kit" || v === "site" || v === "plain";

export const BRAND_SOURCE_LABELS: Record<ReportBrandSource, string> = {
  kit: "My brand",
  site: "This site's brand",
  plain: "Plain",
};

/* ───────────────────────────── fonts ───────────────────────────── */

export interface ReportFont {
  /** Stable id stored in the kit. */
  id: string;
  /** The Google Fonts family name. */
  family: string;
  kind: "sans" | "serif";
  /** Weights the family has, of the ones a report uses (400 body, 700 bold and headings). */
  weights: number[];
}

/**
 * A short list on purpose: families that print well at 9–11 pt, have a real bold, cover Latin
 * and Latin Extended, and pair sensibly. Each is fetched from Google Fonts once, kept in the data
 * folder and embedded in the PDF (lib/reports/brand/fonts); offline, the system font stands in.
 */
export const REPORT_FONTS: readonly ReportFont[] = [
  { id: "inter", family: "Inter", kind: "sans", weights: [400, 700] },
  { id: "manrope", family: "Manrope", kind: "sans", weights: [400, 700] },
  { id: "plus-jakarta-sans", family: "Plus Jakarta Sans", kind: "sans", weights: [400, 700] },
  { id: "dm-sans", family: "DM Sans", kind: "sans", weights: [400, 700] },
  { id: "ibm-plex-sans", family: "IBM Plex Sans", kind: "sans", weights: [400, 700] },
  { id: "source-sans-3", family: "Source Sans 3", kind: "sans", weights: [400, 700] },
  { id: "work-sans", family: "Work Sans", kind: "sans", weights: [400, 700] },
  { id: "lato", family: "Lato", kind: "sans", weights: [400, 700] },
  { id: "montserrat", family: "Montserrat", kind: "sans", weights: [400, 700] },
  { id: "space-grotesk", family: "Space Grotesk", kind: "sans", weights: [400, 700] },
  { id: "merriweather", family: "Merriweather", kind: "serif", weights: [400, 700] },
  { id: "lora", family: "Lora", kind: "serif", weights: [400, 700] },
  { id: "playfair-display", family: "Playfair Display", kind: "serif", weights: [400, 700] },
  { id: "source-serif-4", family: "Source Serif 4", kind: "serif", weights: [400, 700] },
];

/** "system": no download — the operating system's own sans serif. */
export const SYSTEM_FONT_ID = "system";
export const SYSTEM_SANS_STACK =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Helvetica, Arial, "Noto Sans", sans-serif';
export const SYSTEM_SERIF_STACK = 'Georgia, "Times New Roman", "Noto Serif", serif';

export function reportFont(id: string | null | undefined): ReportFont | null {
  return REPORT_FONTS.find((f) => f.id === id) ?? null;
}

export const isReportFontId = (v: unknown): v is string =>
  typeof v === "string" && (v === SYSTEM_FONT_ID || REPORT_FONTS.some((f) => f.id === v));

/**
 * What the user is told when a report's font could not be had (offline, Google not answering):
 * "Space Grotesk could not be downloaded, so this PDF uses the system font." Null when none.
 */
export function fontFallbackNote(missing: readonly string[] | null | undefined): string | null {
  const names = [...new Set((missing ?? []).filter((f) => typeof f === "string" && f.trim()))];
  if (!names.length) return null;
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
  return `${list} could not be downloaded, so this PDF uses the system font${names.length > 1 ? " in their place" : ""}. Make it again once you are online to get ${names.length > 1 ? "them" : "it"}.`;
}

/* ───────────────────────────── the kit ───────────────────────────── */

export interface ReportBrandLogo {
  /** "logo-<sha256>.<ext>" in <data>/reports-brand/ — served by GET /api/reports/brand/logo. */
  file: string;
  mime: string;
  bytes: number;
}

export interface ReportBrandKit {
  v: 1;
  /** Company or agency name. */
  name: string;
  logo: ReportBrandLogo | null;
  /** Up to three "#rrggbb": primary, secondary, accent. */
  colors: string[];
  headingFont: string;
  bodyFont: string;
  /** "Jane Doe, Head of SEO" — falls back to the name. */
  preparedBy: string;
  /** One line: email, phone, site. */
  contact: string;
  /** Running footer on every page after the cover. */
  footer: string;
  /** "Made with RanknestAI" in the footer. Off: the report is the agency's own. */
  madeWith: boolean;
  pageSize: ReportPageSize;
  updatedAt: string | null;
}

export const KIT_LIMITS = {
  name: 80,
  preparedBy: 80,
  contact: 140,
  footer: 140,
  colors: 3,
  /** Logo upload, before base64. */
  logoBytes: 2 * 1024 * 1024,
} as const;

export const LOGO_MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  svg: "image/svg+xml",
};

/** "logo-<sha256>.<ext>": the only name a logo file takes. */
export const LOGO_FILE_RE = /^logo-[a-f0-9]{64}\.(png|jpg|webp|svg)$/;

export function emptyKit(): ReportBrandKit {
  return {
    v: 1,
    name: "",
    logo: null,
    colors: [],
    headingFont: SYSTEM_FONT_ID,
    bodyFont: SYSTEM_FONT_ID,
    preparedBy: "",
    contact: "",
    footer: "",
    madeWith: false,
    pageSize: "A4",
    updatedAt: null,
  };
}

/** True once the user has given the kit anything that shows: a name, a logo or a colour. */
export function kitIsSet(kit: ReportBrandKit | null | undefined): boolean {
  return !!kit && (!!kit.name.trim() || !!kit.logo || kit.colors.length > 0);
}

/** "#AbC" / "abcdef" / " #ABCDEF " → "#abcdef"; null for anything that is not a hex colour. */
export function normalizeHex(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().replace(/^#/, "").toLowerCase();
  if (/^[0-9a-f]{6}$/.test(s)) return `#${s}`;
  if (/^[0-9a-f]{3}$/.test(s)) return `#${s[0]}${s[0]}${s[1]}${s[1]}${s[2]}${s[2]}`;
  return null;
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f\u2028\u2029]/g;

/** One line of plain text, control characters out, bounded. */
export function cleanLine(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  return v.replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * Anything (a stored row, a request body) as a valid kit. Unknown fonts fall back to the system
 * font, colours that are not hex are dropped, and a logo is kept only when its name is one this
 * module would have written.
 */
export function sanitizeKit(raw: unknown): ReportBrandKit {
  const k = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const base = emptyKit();
  const colors: string[] = [];
  if (Array.isArray(k.colors)) {
    for (const c of k.colors) {
      const hex = normalizeHex(c);
      if (hex && !colors.includes(hex)) colors.push(hex);
      if (colors.length >= KIT_LIMITS.colors) break;
    }
  }
  let logo: ReportBrandLogo | null = null;
  const l = k.logo && typeof k.logo === "object" ? (k.logo as Record<string, unknown>) : null;
  if (l && typeof l.file === "string" && LOGO_FILE_RE.test(l.file)) {
    const ext = l.file.split(".").pop() as string;
    logo = { file: l.file, mime: LOGO_MIME_BY_EXT[ext], bytes: Math.max(0, Math.floor(Number(l.bytes) || 0)) };
  }
  return {
    v: 1,
    name: cleanLine(k.name, KIT_LIMITS.name),
    logo,
    colors,
    headingFont: isReportFontId(k.headingFont) ? k.headingFont : base.headingFont,
    bodyFont: isReportFontId(k.bodyFont) ? k.bodyFont : base.bodyFont,
    preparedBy: cleanLine(k.preparedBy, KIT_LIMITS.preparedBy),
    contact: cleanLine(k.contact, KIT_LIMITS.contact),
    footer: cleanLine(k.footer, KIT_LIMITS.footer),
    madeWith: k.madeWith === true,
    pageSize: isReportPageSize(k.pageSize) ? k.pageSize : base.pageSize,
    updatedAt: typeof k.updatedAt === "string" && k.updatedAt.length <= 40 ? k.updatedAt : null,
  };
}

/** The source a new report starts from: the kit when the user has made one, else plain. */
export function defaultBrandSource(kit: ReportBrandKit | null | undefined): ReportBrandSource {
  return kitIsSet(kit) ? "kit" : "plain";
}
