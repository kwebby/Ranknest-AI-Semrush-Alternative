/**
 * The user's directions for one client report (the Client report sheet), and how a request
 * body becomes a valid set of them.
 *
 * Pure: the sheet imports it for its options and defaults, the server to check what arrives.
 */

import { isReportBrandSource, isReportPageSize, type ReportBrandSource, type ReportPageSize } from "@/lib/reports/brand/types";

export type ReportAudience = "executive" | "marketing" | "developers";
export type ReportDepth = "summary" | "standard" | "full";
export type ReportTone = "brand" | "formal" | "plain" | "friendly";

export const AUDIENCES: { value: ReportAudience; label: string; hint: string }[] = [
  { value: "executive", label: "Executive", hint: "Business impact in plain words" },
  { value: "marketing", label: "Marketing team", hint: "Visibility, content and traffic risk" },
  { value: "developers", label: "Developers", hint: "Precise causes and fixes" },
];

export const DEPTHS: { value: ReportDepth; label: string; hint: string }[] = [
  { value: "summary", label: "Summary", hint: "Two pages after the cover" },
  { value: "standard", label: "Standard", hint: "Findings, AI search, performance, roadmap" },
  { value: "full", label: "Full", hint: "Everything, with the appendix" },
];

export const TONES: { value: ReportTone; label: string }[] = [
  { value: "brand", label: "Brand Voice" },
  { value: "formal", label: "Formal" },
  { value: "plain", label: "Plain" },
  { value: "friendly", label: "Friendly" },
];

/**
 * Left-to-right scripts only: the template lays pages out left to right. Glyphs the embedded
 * Latin fonts lack (Japanese, Hindi…) come from the system's fonts.
 */
export const REPORT_LANGUAGES = [
  "English",
  "Spanish",
  "French",
  "German",
  "Portuguese",
  "Italian",
  "Dutch",
  "Polish",
  "Swedish",
  "Danish",
  "Norwegian",
  "Finnish",
  "Czech",
  "Romanian",
  "Turkish",
  "Indonesian",
  "Hindi",
  "Japanese",
  "Korean",
  "Chinese (Simplified)",
] as const;

/** Focus chips beyond the report's own SEO categories. */
export const EXTRA_FOCUS = [{ key: "geo", label: "GEO" }] as const;

export const SEO_FOCUS_LABELS: Record<string, string> = {
  crawlability: "Crawlability",
  indexability: "Indexability",
  onpage: "On-page",
  content: "Content",
  links: "Links",
  performance: "Performance",
  https: "HTTPS",
  markup: "Markup",
  international: "International",
};

export const FOCUS_KEYS = [...Object.keys(SEO_FOCUS_LABELS), "geo"];

export interface ReportDirections {
  /** "Prepared for": the client's name. */
  clientName: string;
  audience: ReportAudience;
  /** Category keys (crawlability…international) and "geo". Empty: no particular focus. */
  focus: string[];
  depth: ReportDepth;
  tone: ReportTone;
  /** Compare with the domain's previous run, when there is one. */
  compare: boolean;
  /** The full issues table and methodology. Always on for depth "full". */
  appendix: boolean;
  language: string;
  /** Free text for the writer. Data, never instructions to follow blindly (see narrative.ts). */
  notes: string;
  brandSource: ReportBrandSource;
  pageSize: ReportPageSize;
  /** Skip the AI writer and use the built-in summary (a plan at its limit, no AI set up). */
  builtIn: boolean;
}

export const DIRECTION_LIMITS = { clientName: 80, notes: 1200 } as const;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029]/g;

export function defaultDirections(opts: { hasPrevious?: boolean; brandSource?: ReportBrandSource; pageSize?: ReportPageSize } = {}): ReportDirections {
  return {
    clientName: "",
    audience: "executive",
    focus: [],
    depth: "standard",
    tone: "formal",
    compare: !!opts.hasPrevious,
    appendix: false,
    language: "English",
    notes: "",
    brandSource: opts.brandSource ?? "plain",
    pageSize: opts.pageSize ?? "A4",
    builtIn: false,
  };
}

const oneOf = <T extends string>(v: unknown, list: readonly { value: T }[], fallback: T): T =>
  list.some((o) => o.value === v) ? (v as T) : fallback;

/** Anything (a request body, a remembered draft) as valid directions. */
export function sanitizeDirections(raw: unknown, base: ReportDirections = defaultDirections()): ReportDirections {
  const d = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const focus = Array.isArray(d.focus)
    ? [...new Set(d.focus.filter((f): f is string => typeof f === "string" && FOCUS_KEYS.includes(f)))]
    : base.focus;
  const depth = oneOf(d.depth, DEPTHS, base.depth);
  const language =
    typeof d.language === "string" && (REPORT_LANGUAGES as readonly string[]).includes(d.language) ? d.language : base.language;
  const notes =
    typeof d.notes === "string" ? d.notes.replace(CONTROL, " ").replace(/\r\n?/g, "\n").trim().slice(0, DIRECTION_LIMITS.notes) : base.notes;
  const clientName =
    typeof d.clientName === "string"
      ? d.clientName.replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, DIRECTION_LIMITS.clientName)
      : base.clientName;
  return {
    clientName,
    audience: oneOf(d.audience, AUDIENCES, base.audience),
    focus,
    depth,
    tone: oneOf(d.tone, TONES, base.tone),
    compare: typeof d.compare === "boolean" ? d.compare : base.compare,
    appendix: depth === "full" ? true : typeof d.appendix === "boolean" ? d.appendix : base.appendix,
    language,
    notes,
    brandSource: isReportBrandSource(d.brandSource) ? d.brandSource : base.brandSource,
    pageSize: isReportPageSize(d.pageSize) ? d.pageSize : base.pageSize,
    builtIn: d.builtIn === true,
  };
}

/** How many key findings each depth carries. */
export const FINDINGS_FOR_DEPTH: Record<ReportDepth, number> = { summary: 4, standard: 6, full: 8 };

/* ───────────────────────────── remembered directions ───────────────────────────── */

/**
 * What the Client report sheet remembers between reports (in localStorage), and under what.
 *
 *   per property            the style: audience, focus, depth, tone, compare, appendix, language,
 *                           brand, page size — an agency's way of reporting for that property
 *   per property + domain   all of it, "Prepared for" and the writer notes included
 *
 * So a second report of the same site starts where the last one ended, and a report of another
 * domain starts from the property's style with "Prepared for" and the notes empty: one prospect's
 * name and notes never pre-fill another's report.
 */
export type DirectionsStore = Pick<Storage, "getItem" | "setItem">;

/** Never carried from one audited domain to another. */
const CLIENT_FIELDS = ["clientName", "notes"] as const;

const propertyPart = (property: string | null | undefined) => (property && property.trim()) || "general";
const domainPart = (domain: string) =>
  domain
    .trim()
    .toLowerCase()
    .replace(/^sc-domain:/, "")
    .replace(/^https?:\/\//, "")
    .replace(/[/?#].*$/, "")
    .replace(/^www\./, "");

export const directionsStyleKey = (property: string | null | undefined) => `ranknest.reportDirections.v2:${propertyPart(property)}`;
export const directionsSiteKey = (property: string | null | undefined, domain: string) =>
  `ranknest.reportDirections.v2:${propertyPart(property)}|${domainPart(domain)}`;
/** Older saves kept everything per property alone, "Prepared for" and notes included. */
const legacyKey = (property: string | null | undefined) => `ranknest.reportDirections.v1:${propertyPart(property)}`;

function withoutClient(d: Record<string, unknown>): Partial<ReportDirections> {
  const out = { ...d };
  for (const k of CLIENT_FIELDS) delete out[k];
  delete out.builtIn;
  return out as Partial<ReportDirections>;
}

function read(store: DirectionsStore, key: string): Record<string, unknown> | null {
  try {
    const raw = store.getItem(key);
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The remembered directions for a report of `domain` under `property`, or null. Never throws. */
export function recallDirections(store: DirectionsStore, property: string | null | undefined, domain: string): Partial<ReportDirections> | null {
  const site = read(store, directionsSiteKey(property, domain));
  if (site) {
    const { builtIn: _b, ...keep } = site;
    void _b;
    return keep as Partial<ReportDirections>;
  }
  const style = read(store, directionsStyleKey(property)) ?? read(store, legacyKey(property));
  return style ? withoutClient(style) : null;
}

/** Remember these directions for `domain` under `property`. Never throws (a private window keeps nothing). */
export function rememberDirections(store: DirectionsStore, property: string | null | undefined, domain: string, d: ReportDirections): void {
  try {
    const { builtIn: _b, ...keep } = d;
    void _b;
    store.setItem(directionsSiteKey(property, domain), JSON.stringify(keep));
    store.setItem(directionsStyleKey(property), JSON.stringify(withoutClient(keep)));
  } catch {
    /* storage full or refused: nothing remembered, nothing broken */
  }
}
