/**
 * The two artefacts a finished Brand Voice profile hands off to a human or an agent:
 * `design.md` (the written brand guide) and the downloadable .zip that bundles it
 * with `colors_and_type.css`, `_ds_manifest.json`, `banned-words.txt`, rendered
 * preview pages, whichever of the logo/favicon/screenshot files load, and `SKILL.md`.
 *
 * design.md is rendered ONCE at build time and stored on the row, so the export
 * always matches what the user reviewed rather than being re-generated on download.
 * That is also why it does not list the zip's files: which assets load is only known at
 * download time. SKILL.md is written then, from the files actually in the zip.
 *
 * Server-only (fetches remote assets, zips with fflate).
 */

import { strToU8, zipSync } from "fflate";
import { fetchPublicBytes } from "@/lib/http/publicUrl";
import { effectiveBannedWords } from "./banned-words";
import { brandPrefix, brandSlug, designSystemManifest, renderBrandCss } from "./tokens";
import type {
  BrandBrain,
  BrandColors,
  BrandDesign,
  BrandFonts,
  BrandTokens,
  BrandVoice,
  ExtractionSource,
  PreviewCard,
} from "./types";

const bullets = (items: string[]): string =>
  items
    .filter(Boolean)
    .map((i) => `- ${i}`)
    .join("\n") || "- _(none detected)_";

export interface DesignMdInput {
  name: string;
  property: string;
  oneLiner: string;
  voice: BrandVoice;
  colors: BrandColors;
  fonts: BrandFonts;
  tokens: BrandTokens;
  companyContext: string;
  visualMood: string;
  iconography: string;
  /** The full blocked list; only the first 24 are printed. */
  bannedSample: string[];
  source: ExtractionSource;
}

/**
 * design.md's pointer to the rest of the download. The sentence that preceded it listed
 * files by name — including SKILL.md, which was never written — and is swapped for this one
 * when older profiles are read (currentDesignMd in ./store).
 */
export const DESIGN_MD_KIT_SENTENCE =
  "This file and the rest of the Brand Voice download are everything an agent or designer needs to create on-brand work for this site — `SKILL.md` in the download lists every file and how to use it.";

export function renderDesignMd(input: DesignMdInput): string {
  const { voice, colors, fonts, tokens } = input;

  const gradientNote = colors.signatureGradient
    ? `\n\nThe signature gradient \`${colors.signatureGradient}\` carries the brand color.`
    : "";

  const swatches = [
    ...colors.brand.map((c) => ({ ...c, group: "Brand" })),
    ...colors.semantic.map((c) => ({ ...c, group: "Semantic" })),
    ...colors.neutrals.map((c) => ({ ...c, group: "Neutral" })),
  ];
  const paletteTable = !swatches.length
    ? "_No colors extracted._"
    : "| Role | Hex | Group |\n|---|---|---|\n" +
      swatches.map((c) => `| ${c.name || c.role || "—"} | \`${c.hex}\` | ${c.group} |`).join("\n");

  return `# ${input.name} — Brand Voice

> ${input.oneLiner}

Auto-extracted by **RanknestAI Brand Voice** from \`${input.property}\` (${
    input.source === "sidecar" ? "rendered with a real browser" : "static HTML parse"
  }). ${DESIGN_MD_KIT_SENTENCE}

---

## Company / product context

${input.companyContext || "_Add context about the company here._"}

---

## 🖋️ Voice & content rules

${voice.summary}

- **Person:** ${voice.person}
- **Casing:** ${voice.casing}
- **Sentence shape:** ${voice.sentenceShape}
- **Tone:** ${voice.tone.join(", ") || "—"}
- **Emoji:** ${voice.emoji}

### Do
${bullets(voice.do)}

### Don't
${bullets(voice.dont)}

### On-brand headlines
${bullets(voice.headlines)}

---

## 🎨 Visual foundations

${input.visualMood || ""}${gradientNote}

### Palette
${paletteTable}

### Typography
- **Primary family:** ${fonts.sans}${
    fonts.mono
      ? `
- **Mono:** ${fonts.mono}`
      : ""
  }
- **Families detected:** ${fonts.families.map((f) => `${f.family} (${f.source})`).join(", ") || fonts.sans}
- **Type ramp:** ${tokens.type.map((t) => t.value).join(" · ")}

### Tokens
- **Radii:** ${tokens.radii.map((t) => `${t.name} ${t.value}`).join(" · ")}
- **Spacing (4px base):** ${tokens.spacing.map((t) => t.value).join(" · ")}
- **Shadows:** ${tokens.shadows.length} levels${tokens.shadows[0] ? ` (e.g. \`${tokens.shadows[0].value}\`)` : ""}

All of the above are CSS variables in \`colors_and_type.css\` (prefix \`--${brandPrefix(input.name)}-*\`).

---

## 🔣 Iconography

${input.iconography || "_Icon style not specified._"}

---

## 🚫 Blocked / robotic words

Every AI tool in RanknestAI avoids the brand's blocked-word list when generating copy, and the content linter flags them in any text. ${input.bannedSample.length} words/phrases are blocked by default; edit the list on the Blocked words tab in Brand Voice. A sample:

${input.bannedSample
  .slice(0, 24)
  .map((w) => `\`${w}\``)
  .join(" · ")}

---

## ⚠️ Caveats

- Colors/fonts/tokens are extracted from the live site — reconcile against canonical brand assets if you have them.
- The logo is the best on-page candidate; upload the official asset for production use.
- ${
    input.source === "fallback"
      ? "The headless browser was unavailable, so this was a static parse (no screenshot, weaker computed styles)."
      : "Computed styles came from a real browser render."
  }
`;
}

interface PreviewPage {
  path: string;
  html: string;
  card: PreviewCard;
}

/** Standalone HTML pages that link back to the exported stylesheet, so the zip previews itself. */
function previewPages(design: BrandDesign, voice: BrandVoice): PreviewPage[] {
  const p = design.prefix;
  const head = `<link rel="stylesheet" href="../colors_and_type.css"><style>body{margin:0;padding:20px;font-family:var(--${p}-font-sans,sans-serif);background:#fff}</style>`;
  const pages: PreviewPage[] = [];

  const swatches = [...design.colors.brand, ...design.colors.semantic].slice(0, 8);
  pages.push({
    path: "preview/colors-brand.html",
    html: `<!doctype html><html><head><meta charset="utf-8">${head}</head><body><div style="display:flex;gap:12px;flex-wrap:wrap">${swatches
      .map(
        (c) =>
          `<div style="text-align:center"><div style="width:88px;height:64px;border-radius:12px;background:${c.hex};border:1px solid #eee"></div><div style="font:600 11px sans-serif;margin-top:6px">${c.name || c.role || ""}</div><div style="font:400 11px monospace;color:#666">${c.hex}</div></div>`,
      )
      .join("")}</div></body></html>`,
    card: {
      path: "preview/colors-brand.html",
      group: "Colors",
      name: "Colors — Brand",
      subtitle: "Extracted brand & semantic palette",
      viewport: "700x180",
    },
  });

  pages.push({
    path: "preview/type.html",
    html: `<!doctype html><html><head><meta charset="utf-8">${head}</head><body><div style="font:800 60px var(--${p}-font-sans);letter-spacing:-.02em;color:${design.colors.brand[0]?.hex ?? "#111"}">${design.name}</div><div style="font:700 30px var(--${p}-font-sans);margin-top:8px">Heading 30px</div><div style="font:400 18px/1.7 var(--${p}-font-sans);color:#444;margin-top:8px">Body copy in ${design.fonts.sans}. The quick brown fox jumps over the lazy dog.</div></body></html>`,
    card: {
      path: "preview/type.html",
      group: "Type",
      name: "Type — Scale",
      subtitle: `${design.fonts.sans} display → body`,
      viewport: "700x220",
    },
  });

  pages.push({
    path: "preview/components-buttons.html",
    html: `<!doctype html><html><head><meta charset="utf-8">${head}</head><body><div style="display:flex;gap:12px;align-items:center">
      <button style="border:0;padding:14px 24px;border-radius:999px;font:600 15px var(--${p}-font-sans);color:#fff;background:${design.colors.signatureGradient ?? design.colors.brand[0]?.hex ?? "#111"}">Primary</button>
      <button style="border:1px solid #111;padding:14px 24px;border-radius:999px;font:600 15px var(--${p}-font-sans);background:#111;color:#fff">Dark</button>
      <button style="border:1.5px solid ${design.colors.brand[0]?.hex ?? "#111"};padding:13px 22px;border-radius:999px;font:600 15px var(--${p}-font-sans);background:#fff;color:${design.colors.brand[0]?.hex ?? "#111"}">Outline</button>
    </div></body></html>`,
    card: {
      path: "preview/components-buttons.html",
      group: "Components",
      name: "Buttons",
      subtitle: "Primary, dark, outline",
      viewport: "700x120",
    },
  });

  pages.push({
    path: "preview/brand-voice.html",
    html: `<!doctype html><html><head><meta charset="utf-8">${head}</head><body><div style="font:800 24px var(--${p}-font-sans);color:#111;display:flex;flex-direction:column;gap:10px">${(voice.headlines.length ? voice.headlines : [design.name])
      .slice(0, 4)
      .map((h) => `<div>${h}</div>`)
      .join("")}</div><div style="font:400 13px var(--${p}-font-sans);color:#666;margin-top:12px">${voice.tone.join(" · ")}</div></body></html>`,
    card: {
      path: "preview/brand-voice.html",
      group: "Brand",
      name: "Brand — Voice in Practice",
      subtitle: "On-brand headlines + tone",
      viewport: "700x200",
    },
  });

  return pages;
}

/** Fetch a logo/favicon/screenshot as raw bytes. Handles data: URIs (the screenshot). */
async function fetchAsset(ref: string): Promise<{ bytes: Uint8Array; ext: string } | null> {
  if (ref.startsWith("data:")) {
    const m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(ref);
    if (!m) return null;
    const mime = m[1] ?? "application/octet-stream";
    const ext = mime.split("/")[1]?.split("+")[0] ?? "bin";
    try {
      return {
        bytes: m[2]
          ? Uint8Array.from(Buffer.from(m[3], "base64"))
          : Uint8Array.from(Buffer.from(decodeURIComponent(m[3]), "utf-8")),
        ext,
      };
    } catch {
      return null;
    }
  }
  try {
    // The logo and favicon addresses come from the crawled site: only a public address is read,
    // every redirect checked (lib/http/publicUrl), never this machine or the user's network.
    const res = await fetchPublicBytes(ref, { maxBytes: 10 * 1024 * 1024, timeoutMs: 12_000, accept: "image/*,*/*;q=0.5" });
    if (!res) return null;
    const type = res.contentType ?? "";
    const ext = type.includes("svg")
      ? "svg"
      : type.includes("png")
        ? "png"
        : type.includes("webp")
          ? "webp"
          : type.includes("jpeg") || type.includes("jpg")
            ? "jpg"
            : type.includes("icon") || ref.endsWith(".ico")
              ? "ico"
              : (ref.split(".").pop()?.split("?")[0]?.slice(0, 4) ?? "img");
    return { bytes: new Uint8Array(res.buf), ext };
  } catch {
    return null;
  }
}

/** What each file in the zip is for, as SKILL.md describes it. Unknown paths are still listed. */
function describeFile(
  path: string,
  ctx: { prefix: string; namespace: string; bannedCount: number; cards: PreviewCard[] },
): string {
  if (path === "design.md") return "the written brand guide: context, voice, palette, type and components. Read it first.";
  if (path === "colors_and_type.css")
    return `every color, font and type step as CSS custom properties (\`--${ctx.prefix}-…\`). Import it rather than retyping values.`;
  if (path === "_ds_manifest.json")
    return `design-system manifest (namespace \`${ctx.namespace}\`) for tools that import one; it points at the CSS and the previews.`;
  if (path === "banned-words.txt")
    return ctx.bannedCount
      ? `${ctx.bannedCount} ${ctx.bannedCount === 1 ? "word or phrase" : "words and phrases"} this brand never uses, one per line.`
      : "the brand's blocked words, one per line (currently empty).";
  if (path.startsWith("preview/")) {
    const card = ctx.cards.find((c) => c.path === path);
    return card
      ? `${card.name} (${card.subtitle}), rendered with the brand's CSS — open it in a browser.`
      : "a rendered reference page — open it in a browser.";
  }
  if (path.startsWith("assets/logo")) return "the logo, as found on the site.";
  if (path.startsWith("assets/favicon")) return "the favicon.";
  if (path.startsWith("assets/screenshot")) return "a screenshot of the live site, for visual reference.";
  return "";
}

/**
 * SKILL.md: the zip's entry point for an AI agent (a skill file — frontmatter, then
 * instructions). Written at download time from the files actually in the zip, so it never
 * promises one that is missing.
 */
export function renderSkillMd(input: {
  name: string;
  property: string;
  prefix: string;
  namespace: string;
  voice: BrandVoice;
  bannedCount: number;
  files: string[];
  /** The preview pages' cards, so each one is named in the file list. */
  cards: PreviewCard[];
}): string {
  const { name, voice } = input;
  // Skill names are lowercase letters, digits and hyphens (max 64); descriptions carry no markup.
  const skillName = `${brandSlug(name)}-brand`.replace(/[^a-z0-9-]/g, "").slice(0, 64) || "brand-voice";
  const plain = (s: string) => s.replace(/[<>\n\r]/g, " ").replace(/\s+/g, " ").trim();
  const host = plain(input.property.replace(/^sc-domain:/, "").replace(/^https?:\/\//, "").replace(/\/$/, ""));
  const description = plain(
    `Use when writing copy or designing anything for ${name} (${host}): on-brand colors, type, voice and blocked words, extracted from the live site by RanknestAI Brand Voice.`,
  ).slice(0, 1024);

  const ctx = { prefix: input.prefix, namespace: input.namespace, bannedCount: input.bannedCount, cards: input.cards };
  const listed = [...input.files, "SKILL.md"].sort((a, b) => {
    const rank = (p: string) => (p === "SKILL.md" ? 0 : p === "design.md" ? 1 : p.includes("/") ? 3 : 2);
    return rank(a) - rank(b) || a.localeCompare(b);
  });
  const inventory = listed
    .map((p) => {
      if (p === "SKILL.md") return "- `SKILL.md` — this file.";
      const what = describeFile(p, ctx);
      return what ? `- \`${p}\` — ${what}` : `- \`${p}\``;
    })
    .join("\n");

  // A profile whose voice was never authored still carries the zip's placeholder
  // (person: "neutral"); a point of view alone is not a voice worth promising.
  const authored = !!(voice.summary || voice.tone.length || voice.do.length || voice.dont.length);
  const voiceLines = (authored ? [
    voice.summary && `- In short: ${voice.summary}`,
    voice.tone.length ? `- Tone: ${voice.tone.join(", ")}.` : "",
    voice.person && `- Point of view: ${voice.person}.`,
    voice.casing && `- Casing: ${voice.casing}`,
    voice.sentenceShape && `- Sentences: ${voice.sentenceShape}`,
    voice.emoji && `- Emoji: ${voice.emoji}`,
    ...voice.do.slice(0, 5).map((d) => `- Do: ${d}`),
    ...voice.dont.slice(0, 5).map((d) => `- Don't: ${d}`),
  ] : []).filter(Boolean);
  const hasCss = input.files.includes("colors_and_type.css");
  const hasBanned = input.files.includes("banned-words.txt") && input.bannedCount > 0;
  const hasPreviews = input.files.some((f) => f.startsWith("preview/"));

  const steps = [
    "Read `design.md` before you write or design anything; it is the source of truth.",
    hasCss
      ? `Take colors, fonts and type sizes from \`colors_and_type.css\` (variables start with \`--${input.prefix}-\`). Never invent a hex value or font the file does not have.`
      : "",
    voiceLines.length ? "Write in the brand voice summarised below; `design.md` has the full guide and example headlines." : "",
    hasBanned
      ? "Before you hand anything over, check it against `banned-words.txt` (case-insensitive, whole words and phrases) and rewrite every hit."
      : "",
    hasPreviews ? "When unsure how something should look, open the pages in `preview/` for the palette, type and buttons in use." : "",
  ]
    .filter(Boolean)
    .map((s, i) => `${i + 1}. ${s}`)
    .join("\n");

  // Quoted: the description contains ": ", which ends a plain YAML scalar. A JSON string is a
  // valid YAML double-quoted scalar.
  return `---
name: ${skillName}
description: ${JSON.stringify(description)}
---

# ${plain(name)} brand kit

Exported from RanknestAI Brand Voice for \`${input.property}\` on ${new Date().toISOString().slice(0, 10)}.

## How to work on-brand

${steps}
${voiceLines.length ? `\n## Voice at a glance\n\n${voiceLines.join("\n")}\n` : ""}
## Files in this download

${inventory}
`;
}

/**
 * Zip the whole Brand Voice profile. Assets that fail to load are simply omitted — a missing
 * favicon must never fail the download. SKILL.md is added last, from what actually made it in.
 */
export async function buildBrandZip(brain: BrandBrain): Promise<Uint8Array> {
  const name = brain.name || brain.property;

  const design: BrandDesign = {
    name,
    prefix: brandPrefix(name),
    colors: brain.colors ?? { brand: [], neutrals: [], semantic: [], gradients: [] },
    fonts: brain.fonts ?? { sans: "Inter", families: [] },
    tokens: brain.tokens ?? { radii: [], shadows: [], spacing: [], type: [] },
  };
  const voice: BrandVoice = brain.voice ?? {
    summary: "",
    tone: [],
    casing: "",
    sentenceShape: "",
    person: "neutral",
    emoji: "",
    do: [],
    dont: [],
    headlines: [],
  };

  const previews = previewPages(design, voice);
  // A machine id tools may already key on; kept from before the Brand Voice rename.
  const namespace = `${brandSlug(name)}_brain`;
  const manifest = designSystemManifest(
    design,
    namespace,
    previews.map((p) => p.card),
  );
  const banned = effectiveBannedWords(brain);

  const files: Record<string, Uint8Array> = {};
  const add = (path: string, text: string) => {
    files[path] = strToU8(text);
  };

  add("design.md", brain.designMd ?? `# ${name}\n\n> ${brain.oneLiner}\n`);
  add("colors_and_type.css", renderBrandCss(design));
  add("_ds_manifest.json", JSON.stringify(manifest, null, 2));
  add("banned-words.txt", banned.join("\n"));
  for (const page of previews) add(page.path, page.html);

  for (const asset of [
    { key: "logo", url: brain.logoUrl, base: "assets/logo" },
    { key: "favicon", url: brain.faviconUrl, base: "assets/favicon" },
    { key: "screenshot", url: brain.screenshotUrl, base: "assets/screenshot" },
  ]) {
    if (!asset.url) continue;
    const loaded = await fetchAsset(asset.url);
    if (loaded) files[`${asset.base}.${loaded.ext}`] = loaded.bytes;
  }

  add(
    "SKILL.md",
    renderSkillMd({
      name,
      property: brain.property,
      prefix: design.prefix,
      namespace,
      voice,
      bannedCount: banned.length,
      files: Object.keys(files),
      cards: previews.map((p) => p.card),
    }),
  );

  return zipSync(files, { level: 6 });
}
