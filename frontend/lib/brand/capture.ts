/**
 * Visit a property's homepage and pull out its design language: palette, fonts,
 * radii/shadows/type scale, logo candidates and a screenshot.
 *
 * Preferred path is the crawl sidecar (POST /brand/extract) — a real headless browser,
 * so we get COMPUTED styles and a PNG. When it isn't running we fall back to a plain
 * read of the HTML's tags, which still yields a title, description, favicon,
 * og:image and a rough palette from the hex literals in the markup. The site decides what that read
 * gets and where it is redirected, so it goes through lib/http/publicUrl like every other page read:
 * a size and a time limit, and every redirect checked. The fallback is
 * recorded in `extraction.source` and surfaced in design.md so nobody mistakes a
 * static parse for a real render.
 *
 * Server-only.
 */

import { envValue } from "@/lib/env-file";
import { firstMeta, readPage } from "@/lib/html/page";
import { keptOutBy, OUR_AGENT } from "@/lib/http/agent";
import { privateHostOf } from "@/lib/http/publicUrl";
import { fetchSite, keepsUsOut, namedUs } from "@/lib/http/robots";
import { sidecarHeaders } from "@/lib/http/sidecar";
import { siteOrigin } from "@/lib/kb/discover";
import type {
  BrandColor,
  BrandColors,
  BrandFontFamily,
  BrandFonts,
  BrandTokens,
  DesignToken,
  SiteCapture,
  SiteExtractRaw,
} from "./types";

/** HTML past this is cut: a homepage's tags come first, and its colours are only a rough guide. */
const MAX_PAGE_BYTES = 4 * 1024 * 1024;
/** The direct read, redirects and body included. */
const PAGE_TIMEOUT_MS = 15_000;

const MONO_RE = /mono|menlo|consolas|courier|cascad|sf ?mono/i;

async function crawlServiceUrl(): Promise<string> {
  return (process.env.CRAWL_SERVICE_URL || (await envValue("CRAWL_SERVICE_URL")) || "").replace(/\/$/, "");
}

/** "0.75rem" → 12. em/rem are resolved against a 16px root, matching the browser default. */
function toPx(value: string): number {
  const m = /([\d.]+)\s*(px|rem|em)?/.exec(value);
  if (!m) return NaN;
  const n = parseFloat(m[1]);
  return m[2] === "rem" || m[2] === "em" ? 16 * n : n;
}

function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const int = parseInt(m[1], 16);
  return [(int >> 16) & 255, (int >> 8) & 255, int & 255];
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (d !== 0) {
    h = ((max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60);
    if (h < 0) h += 360;
  }
  return [h, s, l];
}

/**
 * Bucket the most-used hexes into brand / semantic / neutral.
 *
 * The palette arrives sorted most-used first, so "first seen wins" is really
 * "most-used wins". Brand colors must be saturated (s ≥ 0.45) AND at least 28 units of
 * RGB distance from an existing pick, otherwise a site's 6 near-identical blues would
 * fill all six slots.
 */
function classifyColors(colorCounts: { hex: string; count: number }[]): BrandColors {
  const brand: BrandColor[] = [];
  const neutrals: BrandColor[] = [];
  const semantic: BrandColor[] = [];
  const takenRoles = new Set<string>();
  const brandRgb: [number, number, number][] = [];
  let signatureGradient: string | undefined;

  /** Hue windows for the four conventional UI states — only for vivid mid-tones. */
  const semanticRole = (h: number, s: number, l: number): string | null => {
    if (s < 0.35 || l < 0.18 || l > 0.85) return null;
    if (h >= 95 && h <= 160) return "success";
    if (h >= 38 && h <= 60) return "warning";
    if ((h >= 0 && h <= 14) || h >= 350) return "danger";
    if (h >= 200 && h <= 250) return "info";
    return null;
  };

  for (const { hex } of colorCounts) {
    const rgb = hexToRgb(hex);
    if (!rgb) continue;
    const [h, s, l] = rgbToHsl(...rgb);

    if (s < 0.16 || l < 0.16 || l > 0.92) {
      if (neutrals.length < 10) neutrals.push({ name: "", hex, role: "neutral" });
      continue;
    }

    const role = semanticRole(h, s, l);
    if (role && !takenRoles.has(role)) {
      takenRoles.add(role);
      semantic.push({ name: role, hex, role });
      continue;
    }

    if (s >= 0.45) {
      const tooClose = brandRgb.some(
        (p) => 28 > Math.sqrt((p[0] - rgb[0]) ** 2 + (p[1] - rgb[1]) ** 2 + (p[2] - rgb[2]) ** 2),
      );
      if (brand.length < 6 && !tooClose) {
        brand.push({ name: "", hex, role: "brand" });
        brandRgb.push(rgb);
      }
    } else if (neutrals.length < 10) {
      neutrals.push({ name: "", hex, role: "neutral" });
    }
  }

  if (brand.length >= 2) {
    signatureGradient = `linear-gradient(90deg, ${brand.slice(0, 3).map((c) => c.hex).join(", ")})`;
  }

  return {
    brand,
    neutrals,
    semantic,
    gradients: signatureGradient ? [{ name: "brand", value: signatureGradient }] : [],
    signatureGradient,
  };
}

/**
 * First non-mono family becomes the sans; every later non-mono one is "body".
 * Source is inferred from whether the family showed up in a Google Fonts link or a
 * local @font-face, with the usual OS stack names treated as system.
 */
function buildFonts(raw: SiteExtractRaw): BrandFonts {
  const seen = new Set<string>();
  const families: BrandFontFamily[] = [];
  const google = new Set((raw.googleFontFamilies ?? []).map((f) => f.toLowerCase()));
  const faces = new Set((raw.fontFaces ?? []).map((f) => f.family.toLowerCase()));

  for (const family of raw.fontFamilies ?? []) {
    const key = family.toLowerCase().trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const isMono = MONO_RE.test(family);
    const source = google.has(key)
      ? "google"
      : faces.has(key)
        ? "self-hosted"
        : /system|apple|segoe|roboto|arial|helvetica/i.test(family)
          ? "system"
          : "self-hosted";
    families.push({
      family,
      role: isMono ? "mono" : families.some((f) => f.role !== "mono") ? "body" : "sans",
      stack: isMono
        ? `"${family}", ui-monospace, SFMono-Regular, Menlo, monospace`
        : `"${family}", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`,
      weights: [],
      source,
    });
  }

  return {
    sans: families.find((f) => f.role !== "mono")?.family ?? families[0]?.family ?? "Inter",
    mono: families.find((f) => f.role === "mono")?.family,
    families,
  };
}

const RADIUS_NAMES = ["xs", "sm", "md", "lg", "xl", "2xl"];
const SHADOW_NAMES = ["xs", "sm", "md", "lg", "xl"];

/**
 * Radii and shadows come from the site; spacing and the type ramp are OUR standard
 * scales — sites rarely expose a coherent one, and the export needs a full set.
 */
function buildTokens(raw: SiteExtractRaw): BrandTokens {
  const parsedRadii = Array.from(new Set((raw.radii ?? []).filter((r) => !/%|\//.test(r) && toPx(r) >= 0)))
    .map((v) => ({ v, px: toPx(v) }))
    .filter((r) => !isNaN(r.px) && r.px <= 80)
    .sort((a, b) => a.px - b.px);

  const radii: DesignToken[] = parsedRadii
    .slice(0, 6)
    .map((r, i) => ({ name: RADIUS_NAMES[i] ?? `r${i}`, value: r.v }));
  // the 80px cap above filters out the site's own pill radius, so re-add one
  if (!radii.some((r) => toPx(r.value) >= 999)) radii.push({ name: "pill", value: "999px" });

  const shadows: DesignToken[] = (raw.shadows ?? [])
    .filter((s) => s && s !== "none")
    .slice(0, 5)
    .map((value, i) => ({ name: SHADOW_NAMES[i] ?? `s${i}`, value }));

  const spacing: DesignToken[] = [4, 8, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96].map((n) => ({
    name: String(n / 4),
    value: `${n}px`,
  }));

  const type: DesignToken[] = (
    [
      ["xs", 12],
      ["sm", 14],
      ["base", 16],
      ["md", 18],
      ["lg", 20],
      ["xl", 24],
      ["2xl", 30],
      ["3xl", 36],
      ["4xl", 48],
      ["5xl", 60],
      ["6xl", 76],
    ] as const
  ).map(([name, px]) => ({ name: String(name), value: `${px}px` }));

  return {
    radii,
    shadows,
    spacing,
    type,
    baseFontPx: Math.round(toPx(raw.computed?.body?.size ?? "16px")) || 16,
    defaultRadiusPx: parsedRadii.length ? parsedRadii[Math.floor(parsedRadii.length / 2)].px : 12,
  };
}

/**
 * No sidecar: fetch the HTML ourselves and read what its tags say (lib/html). `own`: the user's own
 * dev-box host, the one private host this may read.
 */
async function fallbackExtract(url: string, own: string | undefined): Promise<SiteExtractRaw> {
  const failed: SiteExtractRaw = { url, ok: false, source: "fallback", note: "extraction failed" };
  try {
    const res = await fetchSite(url, {
      maxBytes: MAX_PAGE_BYTES,
      timeoutMs: PAGE_TIMEOUT_MS,
      truncate: true,
      maxRedirects: 6,
      trustHost: own,
      userAgent: OUR_AGENT,
    });
    if (!res) return failed;
    const html = res.buf.toString("utf8");
    const page = readPage(html);
    const ogImage = firstMeta(page.properties, "og:image");
    const origin = new URL(url).origin;
    const abs = (href: string | undefined) => (href ? new URL(href, origin).href : undefined);

    // the crudest possible palette: count every #rrggbb literal in the markup
    const counts: Record<string, number> = {};
    for (const m of html.matchAll(/#[0-9a-fA-F]{6}\b/g)) {
      counts[m[0].toLowerCase()] = (counts[m[0].toLowerCase()] ?? 0) + 1;
    }
    const colorCounts = Object.entries(counts)
      .map(([hex, count]) => ({ hex, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 24);

    return {
      url,
      finalUrl: res.url || url,
      statusCode: res.status,
      ok: res.status >= 200 && res.status < 300,
      source: "fallback",
      title: page.title,
      description: firstMeta(page.names, "description") || undefined,
      ogImage: abs(ogImage),
      faviconHref: abs(page.icon),
      colorCounts,
      note: "sidecar unreachable — minimal HTML parse only",
    };
  } catch {
    return failed;
  }
}

/** Capture one property's homepage and normalise it into a brand-shaped payload. */
export async function captureSite(property: string): Promise<SiteCapture> {
  const url = siteOrigin(property);
  // "" means the property is not a website (Android app, or a platform property for
  // Instagram/TikTok/X/YouTube). Say so rather than capturing some unrelated homepage.
  if (!url) {
    throw new Error(
      `${property} isn't a website property, so there's no site to capture. Brand Voice needs a Domain or URL-prefix property.`,
    );
  }
  const sidecar = await crawlServiceUrl();
  // The property is the user's own: on a dev box, whichever reader is used may open that one host.
  const own = await privateHostOf(url);

  let raw: SiteExtractRaw | null = null;
  if (sidecar) {
    try {
      // 90s: a cold headless browser + full-page screenshot is genuinely slow.
      const res = await fetch(`${sidecar}/brand/extract`, {
        method: "POST",
        headers: sidecarHeaders(sidecar),
        body: JSON.stringify(own ? { url, allow_host: own } : { url }),
        signal: AbortSignal.timeout(90_000),
      });
      if (res.ok) raw = (await res.json()) as SiteExtractRaw;
    } catch {
      // fall through to the static parse
    }
  }
  // Before anything is written about a homepage nobody read.
  if (raw ? namedUs(raw.error) : await keepsUsOut(url, own)) {
    throw new Error(`${keptOutBy(new URL(url).hostname)}, so its homepage can't be read. If the site is yours, take that rule out. RanknestAI sees the change within an hour.`);
  }
  if (!raw) raw = await fallbackExtract(url, own);

  const colorCounts = raw.colorCounts ?? [];
  const colors = classifyColors(colorCounts);
  const fonts = buildFonts(raw);
  const tokens = buildTokens(raw);

  return {
    extraction: {
      url,
      finalUrl: raw.finalUrl,
      title: raw.title,
      description: raw.description,
      ok: !!raw.ok,
      source: raw.source === "sidecar" ? "sidecar" : "fallback",
      computed: raw.computed,
      colorCounts,
      fontFamilies: raw.fontFamilies,
      googleFonts: raw.googleFontFamilies,
      fontFaces: (raw.fontFaces ?? []).map((f) => ({ family: f.family, weight: f.weight ?? undefined })),
      radii: raw.radii,
      shadows: raw.shadows,
      logoCandidates: raw.logoCandidates,
      faviconHref: raw.faviconHref ?? undefined,
      ogImage: raw.ogImage ?? undefined,
    },
    colors,
    fonts,
    tokens,
    screenshot: raw.screenshot ?? null,
    logoCandidates: raw.logoCandidates ?? [],
    faviconHref: raw.faviconHref ?? null,
    ogImage: raw.ogImage ?? null,
    title: raw.title ?? "",
    description: raw.description ?? "",
  };
}
