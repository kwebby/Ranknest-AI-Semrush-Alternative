/**
 * Everything a report template needs to wear a brand, resolved once per report: colours checked
 * and made readable, the logo inlined as a data: URI, fonts embedded (or the system stack).
 *
 *   "kit"   the user's kit (Settings → Report branding)
 *   "site"  the audited domain's own Brand Voice (siteBrandFor): its top brand colours, its logo
 *           (fetched now and inlined — Brand Voice keeps a remote URL), its Google font when it
 *           has one
 *   "plain" neutral ink and the system font, no logo
 *
 * The authorship lines (prepared by, contact, footer, "Made with RanknestAI") come from the kit
 * whatever the source.
 *
 * Server-only.
 */

import { normalizeDomain } from "@/lib/audit/domain";
import { getBrain, listBrains } from "@/lib/brand/store";
import type { BrandBrain } from "@/lib/brand/types";
import { inkOn, readableOnWhite, tint } from "./color";
import { embedFont, isFontFamilyName } from "./fonts";
import { fetchPublicBytes } from "./remote";
import { reportLogoDataUri } from "./store";
import {
  SYSTEM_FONT_ID,
  SYSTEM_SANS_STACK,
  SYSTEM_SERIF_STACK,
  kitIsSet,
  normalizeHex,
  reportFont,
  type ReportBrandKit,
  type ReportBrandSource,
} from "./types";

export interface ResolvedFont {
  /** The embedded family, or null for the system font. */
  family: string | null;
  /** The full CSS font-family value, the embedded family first. */
  stack: string;
}

export interface ResolvedBrand {
  source: ReportBrandSource;
  /** Whose look it is: the agency (kit), the site's brand name, or "". */
  name: string;
  logo: string | null;
  /** All "#rrggbb", checked. */
  palette: {
    primary: string;
    secondary: string;
    accent: string;
    /** Text colour on a primary block. */
    onPrimary: string;
    /** The primary, darkened if needed so it reads as text on white. */
    primaryText: string;
    accentText: string;
    /** Pale washes for panels. */
    primaryWash: string;
    accentWash: string;
  };
  heading: ResolvedFont;
  body: ResolvedFont;
  /** @font-face rules (data: URIs), "" when nothing was embedded. */
  fontCss: string;
  /** Fonts that were asked for but could not be had (offline): the caller tells the user (fontFallbackNote). */
  missingFonts: string[];
  preparedBy: string;
  contact: string;
  footer: string;
  madeWith: boolean;
}

/** The neutral look: slate ink, one restrained teal. */
const PLAIN = { primary: "#1e293b", secondary: "#475569", accent: "#0f766e" };

function palette(colors: (string | null | undefined)[]): ResolvedBrand["palette"] {
  const hexes = colors.map((c) => normalizeHex(c)).filter((c): c is string => !!c);
  const primary = hexes[0] ?? PLAIN.primary;
  const secondary = hexes[1] ?? (hexes[0] ? readableOnWhite(primary, 3) : PLAIN.secondary);
  const accent = hexes[2] ?? hexes[1] ?? (hexes[0] ? primary : PLAIN.accent);
  return {
    primary,
    secondary,
    accent,
    onPrimary: inkOn(primary),
    primaryText: readableOnWhite(primary),
    accentText: readableOnWhite(accent),
    primaryWash: tint(primary, 0.92),
    accentWash: tint(accent, 0.9),
  };
}

/** A CSS font stack from a Brand Voice profile: family names in quotes, generic keywords bare. */
function safeStack(stack: string | undefined, fallback: string): string {
  if (!stack) return fallback;
  const parts = stack
    .split(",")
    .map((p) => p.trim().replace(/^['"]|['"]$/g, ""))
    .filter((p) => /^[A-Za-z0-9 -]{1,60}$/.test(p))
    .slice(0, 6)
    .map((p) => (/^(?:sans-serif|serif|monospace|system-ui|ui-sans-serif|ui-serif)$/.test(p) ? p : `"${p}"`));
  return parts.length ? `${parts.join(", ")}, ${fallback}` : fallback;
}

async function font(
  family: string | null,
  kind: "sans" | "serif",
  weights: number[],
  fallbackStack: string | undefined,
  signal: AbortSignal | undefined,
  missing: string[],
): Promise<{ font: ResolvedFont; css: string }> {
  const generic = kind === "serif" ? SYSTEM_SERIF_STACK : SYSTEM_SANS_STACK;
  const base = safeStack(fallbackStack, generic);
  if (!family) return { font: { family: null, stack: base }, css: "" };
  const embedded = await embedFont(family, weights, { signal });
  if (!embedded) {
    missing.push(family);
    return { font: { family: null, stack: base }, css: "" };
  }
  return { font: { family: embedded.family, stack: `"${embedded.family}", ${base}` }, css: embedded.faceCss };
}

/* ───────────────────────────── site logo ───────────────────────────── */

const LOGO_MAX_BYTES = 1.5 * 1024 * 1024;
const LOGO_TIMEOUT_MS = 10_000;

function imageMime(buf: Buffer): string | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf.subarray(1, 4).toString("latin1") === "PNG") return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 12 && buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (buf.length >= 6 && buf.subarray(0, 6).toString("latin1").startsWith("GIF8")) return "image/gif";
  const head = buf.subarray(0, 2048).toString("utf8").replace(/^\uFEFF/, "").trimStart();
  // One comment at most: several in a row also read as one, and `*` instead of `?` takes twice as long
  // for each comment when there's no <svg> after them, so a 2 KB file wasn't finished after 30 seconds.
  if (/^(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)?(?:<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head)) return "image/svg+xml";
  return null;
}

/**
 * A Brand Voice logo (remote URL or data: URI) as a data: URI, checked to be an image by its own
 * bytes. Null when it cannot be fetched or is not an image.
 */
export async function inlineSiteLogo(ref: string | null | undefined, signal?: AbortSignal): Promise<string | null> {
  if (!ref) return null;
  let buf: Buffer | null = null;
  if (ref.startsWith("data:")) {
    const m = /^data:[^;,]*(;base64)?,([\s\S]*)$/.exec(ref);
    if (!m) return null;
    try {
      buf = m[1] ? Buffer.from(m[2], "base64") : Buffer.from(decodeURIComponent(m[2]), "utf8");
    } catch {
      return null;
    }
  } else {
    // A crawled site chose this URL: fetched only from the public internet, every redirect hop
    // checked, the host's addresses checked as the socket connects (./remote).
    const got = await fetchPublicBytes(ref, {
      maxBytes: LOGO_MAX_BYTES,
      timeoutMs: LOGO_TIMEOUT_MS,
      signal,
      accept: "image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5",
    });
    buf = got?.buf ?? null;
  }
  if (!buf || !buf.length || buf.length > LOGO_MAX_BYTES) return null;
  const mime = imageMime(buf);
  return mime ? `data:${mime};base64,${buf.toString("base64")}` : null;
}

/**
 * The Brand Voice profile of the AUDITED site: a ready profile whose property is the same domain,
 * the selected property's own first when it is that domain. Never the selected property's profile
 * for another domain: a prospect audited while a client is selected (or a run filed under another
 * connected property's Brain) must not wear that client's logo, colours or voice. Null when the
 * audited domain has no ready profile.
 */
export async function siteBrandFor(property: string | null | undefined, domain: string): Promise<BrandBrain | null> {
  try {
    const want = normalizeDomain(domain);
    if (!want) return null;
    // The audited domain itself, or the closest domain it sits under: an audit of
    // blog.alpha.example is Alpha's, so it takes alpha.example's profile when the blog has none of
    // its own. Only parents count — never a sibling subdomain or a different client's domain.
    const covers = (d: string) => d === want || want.endsWith(`.${d}`);
    if (property) {
      const own = normalizeDomain(property);
      if (own === want) {
        const brain = await getBrain(property);
        if (brain && brain.status === "ready") return brain;
      }
    }
    const candidates = (await listBrains())
      .filter((b) => b.status === "ready")
      .map((b) => ({ property: b.property, d: normalizeDomain(b.property) }))
      .filter((c) => c.d && covers(c.d))
      // The exact domain first, then the most specific parent.
      .sort((a, b) => (a.d === want ? -1 : b.d === want ? 1 : b.d.length - a.d.length));
    for (const c of candidates) {
      const brain = await getBrain(c.property);
      if (brain && brain.status === "ready") return brain;
    }
    return null;
  } catch {
    return null;
  }
}

/* ───────────────────────────── resolve ───────────────────────────── */

const HEADING_WEIGHTS = [700];
const BODY_WEIGHTS = [400, 700];

/**
 * The look for one report. `site` is the Brand Voice profile to use for source "site" (look it
 * up with siteBrandFor); without one, "site" falls back to plain colours.
 */
export async function resolveReportBrand(
  source: ReportBrandSource,
  input: { kit: ReportBrandKit; site?: BrandBrain | null; signal?: AbortSignal },
): Promise<ResolvedBrand> {
  const { kit, site, signal } = input;
  const missing: string[] = [];
  const authorship = {
    preparedBy: kit.preparedBy || kit.name,
    contact: kit.contact,
    footer: kit.footer,
    madeWith: kit.madeWith,
  };

  if (source === "kit" && kitIsSet(kit)) {
    const h = kit.headingFont === SYSTEM_FONT_ID ? null : reportFont(kit.headingFont);
    const b = kit.bodyFont === SYSTEM_FONT_ID ? null : reportFont(kit.bodyFont);
    // One request for both when they are the same family: the heading weight rides along.
    const same = h && b && h.id === b.id;
    const [heading, body] = await Promise.all([
      font(h?.family ?? null, h?.kind ?? "sans", same ? [...BODY_WEIGHTS] : HEADING_WEIGHTS, undefined, signal, missing),
      font(b?.family ?? null, b?.kind ?? "sans", BODY_WEIGHTS, undefined, signal, missing),
    ]);
    return {
      source: "kit",
      name: kit.name,
      logo: await reportLogoDataUri(kit.logo),
      palette: palette(kit.colors),
      heading: heading.font,
      body: body.font,
      fontCss: same ? body.css : [heading.css, body.css].filter(Boolean).join("\n"),
      missingFonts: [...new Set(missing)],
      ...authorship,
    };
  }

  if (source === "site" && site) {
    const families = site.fonts?.families ?? [];
    const pick = (role: "sans" | "body") =>
      families.find((f) => f.role === role && f.source === "google" && isFontFamilyName(f.family)) ?? null;
    const headingFam = pick("sans") ?? families.find((f) => f.source === "google" && isFontFamilyName(f.family)) ?? null;
    const bodyFam = pick("body") ?? headingFam;
    const same = !!headingFam && !!bodyFam && headingFam.family === bodyFam.family;
    const [heading, body] = await Promise.all([
      font(headingFam?.family ?? null, "sans", same ? BODY_WEIGHTS : HEADING_WEIGHTS, headingFam?.stack ?? families[0]?.stack, signal, missing),
      font(bodyFam?.family ?? null, "sans", BODY_WEIGHTS, bodyFam?.stack ?? families[0]?.stack, signal, missing),
    ]);
    return {
      source: "site",
      name: site.name,
      logo: await inlineSiteLogo(site.logoUrl, signal),
      palette: palette((site.colors?.brand ?? []).slice(0, 3).map((c) => c.hex)),
      heading: heading.font,
      body: body.font,
      fontCss: same ? body.css : [heading.css, body.css].filter(Boolean).join("\n"),
      missingFonts: [...new Set(missing)],
      ...authorship,
    };
  }

  return {
    source: "plain",
    name: "",
    logo: null,
    palette: palette([]),
    heading: { family: null, stack: SYSTEM_SANS_STACK },
    body: { family: null, stack: SYSTEM_SANS_STACK },
    fontCss: "",
    missingFonts: [],
    ...authorship,
  };
}
