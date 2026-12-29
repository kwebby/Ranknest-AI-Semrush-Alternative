/**
 * Turn a captured brand into design tokens: CSS custom properties, the
 * `colors_and_type.css` stylesheet, and the `_ds_manifest.json` a design-system
 * viewer reads. Everything is namespaced with a 2-letter prefix derived from the
 * brand name so several brands' stylesheets can coexist in one project.
 *
 * Pure functions — client-safe.
 */

import type {
  BrandDesign,
  CssVariable,
  DesignSystemManifest,
  PreviewCard,
} from "./types";

/** URL/file-safe brand slug, e.g. "Acme Corp" → "acme-corp". */
export function brandSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "brand"
  );
}

/** CSS variable namespace: initials of the first two words, else the first two chars. */
export function brandPrefix(name: string): string {
  const words = name
    .replace(/[^a-zA-Z0-9 ]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return words.length >= 2
    ? (words[0][0] + words[1][0]).toLowerCase()
    : (words[0] ?? "brand").slice(0, 2).toLowerCase();
}

/** Perceived brightness 0–1, used to order neutrals darkest → lightest. */
function luminance(hex: string): number {
  const int = parseInt(hex.slice(1), 16);
  return (0.299 * ((int >> 16) & 255) + 0.587 * ((int >> 8) & 255) + 0.114 * (int & 255)) / 255;
}

/** Neutrals get semantic UI names in brightness order — darkest is the ink color. */
const NEUTRAL_NAMES = ["ink", "fg", "fg-muted", "border", "surface-2", "bg-tint", "bg"];

export function cssVariables(design: BrandDesign): CssVariable[] {
  const p = design.prefix;
  const out: CssVariable[] = [];
  const { colors, fonts, tokens } = design;

  colors.brand.forEach((c, i) => {
    out.push({ name: `--${p}-brand${i === 0 ? "" : "-" + (i + 1)}`, value: c.hex, kind: "color" });
  });
  if (colors.brand[0]) out.push({ name: `--${p}-primary`, value: colors.brand[0].hex, kind: "color" });
  if (colors.brand[1]) out.push({ name: `--${p}-secondary`, value: colors.brand[1].hex, kind: "color" });
  colors.gradients.forEach((g, i) => {
    out.push({ name: `--${p}-gradient${i === 0 ? "" : "-" + (i + 1)}`, value: g.value, kind: "other" });
  });

  [...colors.neutrals]
    .sort((a, b) => luminance(a.hex) - luminance(b.hex))
    .forEach((c, i) => {
      const name = NEUTRAL_NAMES[Math.min(i, NEUTRAL_NAMES.length - 1)];
      // past the named set we keep appending onto "bg" with an index suffix
      out.push({
        name: `--${p}-${name}${i >= NEUTRAL_NAMES.length ? "-" + i : ""}`,
        value: c.hex,
        kind: "color",
      });
    });

  colors.semantic.forEach((c) => {
    out.push({ name: `--${p}-${c.role || c.name}`, value: c.hex, kind: "color" });
  });

  out.push({
    name: `--${p}-font-sans`,
    value:
      fonts.families.find((f) => f.role !== "mono")?.stack ??
      `"${fonts.sans}", ui-sans-serif, system-ui, sans-serif`,
    kind: "font",
  });
  if (fonts.mono) {
    out.push({
      name: `--${p}-font-mono`,
      value:
        fonts.families.find((f) => f.role === "mono")?.stack ?? `"${fonts.mono}", ui-monospace, monospace`,
      kind: "font",
    });
  }

  tokens.type.forEach((t) => out.push({ name: `--${p}-text-${t.name}`, value: t.value, kind: "font" }));
  tokens.spacing.forEach((t) => out.push({ name: `--${p}-space-${t.name}`, value: t.value, kind: "spacing" }));
  tokens.radii.forEach((t) => out.push({ name: `--${p}-radius-${t.name}`, value: t.value, kind: "radius" }));
  tokens.shadows.forEach((t) => out.push({ name: `--${p}-shadow-${t.name}`, value: t.value, kind: "shadow" }));

  return out;
}

/** The `colors_and_type.css` file shipped in the brand export. */
export function renderBrandCss(design: BrandDesign): string {
  const vars = cssVariables(design);

  const googleFamilies = design.fonts.families.filter((f) => f.source === "google").map((f) => f.family);
  const fontImport = googleFamilies.length
    ? `@import url('https://fonts.googleapis.com/css2?${googleFamilies
        .map((f) => `family=${encodeURIComponent(f).replace(/%20/g, "+")}:wght@400;500;600;700;800`)
        .join("&")}&display=swap');\n\n`
    : "";

  const section = (label: string, kinds: CssVariable["kind"][]): string => {
    const rows = vars.filter((v) => kinds.includes(v.kind));
    if (!rows.length) return "";
    const width = Math.max(...rows.map((r) => r.name.length));
    return `  /* ${label} */\n` + rows.map((r) => `  ${r.name.padEnd(width)}: ${r.value};`).join("\n") + "\n\n";
  };

  return (
    `/* =========================================================
   ${design.name} — Colors & Type Foundations
   Auto-extracted by RanknestAI Brand Voice
   ========================================================= */

` +
    fontImport +
    `:root {\n` +
    // all three color groups live in one block; relabel it after the fact
    section("Brand colors", ["color"]).replace("/* Brand colors */", "/* Brand & neutral & semantic colors */") +
    section("Gradients & misc", ["other"]) +
    section("Typography", ["font"]) +
    section("Spacing", ["spacing"]) +
    section("Radii", ["radius"]) +
    section("Shadows", ["shadow"]) +
    `}\n`
  );
}

/** `_ds_manifest.json` — tokens + fonts + the preview cards, for a DS browser. */
export function designSystemManifest(
  design: BrandDesign,
  namespace: string,
  cards: PreviewCard[],
): DesignSystemManifest {
  return {
    namespace,
    // A machine marker in exported manifests; kept from before the Brand Voice rename.
    source: "ranknestai-brand-brain",
    globalCssPaths: ["colors_and_type.css"],
    components: [],
    startingPoints: [],
    templates: [],
    themes: [],
    cards,
    tokens: cssVariables(design).map((v) => ({
      name: v.name,
      value: v.value,
      kind: v.kind,
      definedIn: "colors_and_type.css",
    })),
    fonts: design.fonts.families.map((f) => ({
      family: f.family,
      role: f.role,
      source: f.source,
      stack: f.stack,
    })),
    brandFonts: design.fonts.families.map((f) => ({
      family: f.family,
      status: f.source === "system" ? "system" : "ok",
    })),
  };
}
