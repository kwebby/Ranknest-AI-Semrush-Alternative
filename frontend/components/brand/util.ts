import type { BrandBrain } from "@/lib/brand/types";

/**
 * Search Console siteUrls come in two shapes — `sc-domain:example.com` and
 * `https://example.com/`. Brand Voice shows the bare hostname for both.
 */
export const cleanPropertyName = (siteUrl: string): string =>
  siteUrl
    .replace(/^sc-domain:/, "")
    .replace(/^https?:\/\//, "")
    .replace(/\/$/, "");

/* ───────────────────────────── colours ───────────────────────────── */

/**
 * A colour read from a website, or null. These come from saved data, so only plain colours are used:
 * a CSS background can load an address, such as url(/api/cron).
 */
export function safeColor(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  return /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v) || /^(?:rgb|hsl)a?\([\d\s.,%/+-]+(?:deg)?[\d\s.,%/+-]*\)$/i.test(v) ? v : null;
}

/** A gradient made only of colours, directions and numbers, or null (see safeColor). */
export function safeGradient(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  if (!/^(?:repeating-)?(?:linear|radial|conic)-gradient\([^;{}\\"'<>]*\)$/i.test(v) || v.length > 600) return null;
  // Every function in it must be a colour, and every word one a gradient can have.
  const inside = v.slice(v.indexOf("(") + 1, -1).replace(/\b(?:rgb|hsl)a?\([\d\s.,%/+-]*(?:deg)?[\d\s.,%/+-]*\)/gi, " ");
  if (/[()]/.test(inside)) return null;
  const words = inside.replace(/#[0-9a-f]{3,8}\b/gi, " ").match(/[a-z][a-z-]*/gi) ?? [];
  const known = /^(?:to|at|from|in|top|right|bottom|left|center|circle|ellipse|closest-side|closest-corner|farthest-side|farthest-corner|deg|turn|rad|grad|px|em|rem|vw|vh|transparent|black|white)$/i;
  return words.every((w) => known.test(w)) ? v : null;
}

/** A length ("12px", "50%") or a plain shadow read from a website, with nothing in it that could load or run. */
export function safeSize(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  return /^(?:[\d.]+(?:px|rem|em|%)?\s*\/?\s*){1,8}$/i.test(v) ? v : null;
}
export function safeShadow(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  if (!v || v.length > 400 || /[;{}\\"'<>]/.test(v)) return null;
  const rest = v
    .replace(/\b(?:rgb|hsl)a?\([\d\s.,%/+-]*\)/gi, " ")
    .replace(/#[0-9a-f]{3,8}\b/gi, " ")
    .replace(/\binset\b|\bnone\b/gi, " ");
  return /^[\s\d.,+-]*(?:(?:px|rem|em)[\s\d.,+-]*)*$/i.test(rest) ? v : null;
}

/** A font family's name for CSS. Only letters, numbers, spaces and hyphens, so it can't add anything else. */
export const fontStack = (family: string | null | undefined): string => {
  const name = (family ?? "").replace(/[^\p{L}\p{N} _-]/gu, "").trim();
  return `${name ? `"${name}", ` : ""}var(--font-body), sans-serif`;
};

/** How light a #rrggbb or #rgb colour is, 0 to 1 (WCAG relative luminance), or null for anything else. */
export function luminance(color: string): number | null {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color);
  const long = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  const parts = long ? long.slice(1) : short ? short.slice(1).map((c) => c + c) : null;
  if (!parts) return null;
  const [r, g, b] = parts.map((p) => {
    const c = parseInt(p, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast between two #rrggbb colours, 1 to 21. 1 when either can't be read. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  if (x === null || y === null) return 1;
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const DARK = "#111827";
const LIGHT = "#ffffff";

/** Black or white, whichever is easier to read on all of these colours. */
export function readableOn(...colors: string[]): string {
  const worst = (ink: string) => Math.min(...colors.map((c) => contrast(ink, c)));
  return worst(DARK) >= worst(LIGHT) ? DARK : LIGHT;
}

/** The brand's own light background and dark text, from its neutrals. Plain white and near-black when it has none that are readable. */
export function brandPaper(brain: Pick<BrandBrain, "colors">): { paper: string; ink: string } {
  const neutrals = (brain.colors?.neutrals ?? []).flatMap((c) => {
    const hex = safeColor(c.hex);
    const l = hex ? luminance(hex) : null;
    return hex && l !== null ? [{ hex, l }] : [];
  });
  // The least bright of the very light ones, so it isn't just white.
  const paper = neutrals.filter((n) => n.l >= 0.82).sort((a, b) => a.l - b.l)[0]?.hex ?? LIGHT;
  const ink = neutrals.filter((n) => contrast(n.hex, paper) >= 7).sort((a, b) => a.l - b.l)[0]?.hex ?? DARK;
  return { paper, ink };
}

/* ───────────────────────────── clearing ───────────────────────────── */

const list = (items: string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/**
 * Exactly what Clear removes, for its confirmation: the property's whole saved record (DELETE
 * /api/brand), and what the Brain remembers about it. Only parts this brand has are listed, and
 * anything the user wrote is counted.
 */
export function whatClearRemoves(brain: BrandBrain): string[] {
  const n = (count: number, word: string) => `${count.toLocaleString("en")} ${word}${count === 1 ? "" : "s"}`;
  const look = [
    brain.colors ? "colors" : "",
    brain.fonts ? "fonts" : "",
    brain.logoUrl ? "logo" : "",
    brain.screenshotUrl ? "homepage screenshot" : "",
    brain.tokens ? "design tokens" : "",
  ].filter(Boolean);
  const words = [brain.customWords.length ? `${n(brain.customWords.length, "word")} you added` : "", brain.allowedWords.length ? `${n(brain.allowedWords.length, "word")} you allowed` : ""].filter(Boolean);
  return [
    look.length ? `Its ${list(look)}` : "",
    // Clear deletes the one_liner column too, so it's said.
    brain.oneLiner ? "Its one-line description" : "",
    brain.voice ? "Its voice rules and on-brand headlines, including any edits you made" : "",
    `Its blocked words${words.length ? `, including ${list(words)}` : ""}`,
    "Any changes you made to its content formats, which go back to the defaults",
    brain.designMd ? "design.md" : "",
    "Both “Apply across AI tools” settings",
    "What the Brain remembers about this brand voice",
  ].filter(Boolean);
}

/** Whether a saved answer is about this property. The server answers for another site when it doesn't know this one. */
export const isFor = (property: string, answered: string | null | undefined): boolean => answered === property;

/* ───────────────────────────── the copy test ───────────────────────────── */

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The scanned text in pieces, with the flagged words marked: the same matching as lib/brand/lint.
 * Sentence shapes ("Structural tell") have a name but no words of their own, so they're only in the list.
 */
export function markWords(text: string, words: readonly string[]): { text: string; hit: boolean }[] {
  const parts = words
    .map((w) => w.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((w) => (/^[\w'-]+$/.test(w) ? `\\b${escape(w)}\\b` : escape(w).replace(/\s+/g, "\\s+")));
  if (!parts.length) return text ? [{ text, hit: false }] : [];
  const out: { text: string; hit: boolean }[] = [];
  let from = 0;
  for (const m of text.matchAll(new RegExp(parts.join("|"), "gi"))) {
    if (!m[0]) continue;
    if (m.index > from) out.push({ text: text.slice(from, m.index), hit: false });
    out.push({ text: m[0], hit: true });
    from = m.index + m[0].length;
  }
  if (from < text.length) out.push({ text: text.slice(from), hit: false });
  return out;
}
