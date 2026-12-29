/**
 * Turning the wizard's answers into a gpt-image-2 prompt.
 *
 * This file decides output quality more than any other, so the shape is deliberate.
 *
 * SPATIAL, NOT ADJECTIVAL. gpt-image-2 has no layout parameter — composition can only be
 * expressed in words, and it holds far better when the prompt describes the frame as
 * regions ("the subject occupies the right third, facing left; the headline fills the left
 * two-thirds") than when it lists adjectives and hopes. So the prompt is assembled from an
 * ordered spatial template, never by concatenating the user's choices.
 *
 * TEXT IS QUOTED AND CONSTRAINED. The single most common failure in AI thumbnails is
 * mangled lettering, so the headline is quoted exactly once, given a word budget, and the
 * model is told not to add any other text.
 *
 * WRITTEN FOR THE SIDEBAR, NOT THE PREVIEW. A thumbnail is judged at ~120px wide, so the
 * prompt asks for heavy weight and hard contrast rather than fine detail that dissolves.
 *
 * Client-safe: no server imports, so the wizard can show a live prompt preview.
 */

import { normalisePosition, type PersonSpec, type Position, type TextEmphasis, type ThumbSpec } from "./types";

/** Default output. Overridden per project by spec.aspectRatio via sizeForRatio(). */
export const THUMB_SIZE = "1536x1024";

/**
 * Each cell described as an area of the frame, not a coordinate.
 *
 * gpt-image-2 has no layout parameter, so placement exists only in words — and it holds far
 * better when a region is named ("the upper-left area") than when a position is asserted.
 */
const REGION: Record<Position, string> = {
  "top-left": "the upper-left area of the frame",
  "top-center": "across the top-centre of the frame",
  "top-right": "the upper-right area of the frame",
  "center-left": "the left third of the frame, vertically centred",
  center: "the centre of the frame",
  "center-right": "the right third of the frame, vertically centred",
  "bottom-left": "the lower-left area of the frame",
  "bottom-center": "across the bottom-centre of the frame",
  "bottom-right": "the lower-right area of the frame",
};

/**
 * Where a person should look, given where they stand.
 *
 * Everyone angles back toward the middle: a subject on the right gazing further right reads
 * as though they are ignoring the thumbnail, which is the single most common way an
 * otherwise good composition falls apart.
 */
const GAZE: Record<Position, string> = {
  "top-left": "angled down and to the right, back toward the middle of the frame",
  "top-center": "facing the viewer",
  "top-right": "angled down and to the left, back toward the middle of the frame",
  "center-left": "angled slightly toward the right of the frame",
  center: "facing the viewer",
  "center-right": "angled slightly toward the left of the frame",
  "bottom-left": "angled up and to the right, back toward the middle of the frame",
  "bottom-center": "facing the viewer",
  "bottom-right": "angled up and to the left, back toward the middle of the frame",
};

/**
 * These maps cover the offered presets. Every control is a typeable combo box, so an
 * unrecognised value is a user's own words — passed through verbatim rather than replaced
 * with a default, which would silently discard what they asked for.
 */
const FONT_DIRECTIVE: Record<string, string> = {
  bold: "a very heavy geometric sans-serif, all caps, tight letter spacing",
  italic: "a heavy italic sans-serif, all caps, leaning forward for momentum",
  comic: "a bold rounded comic-book face with a thick outline",
  editorial: "a high-contrast editorial serif in title case",
  condensed: "a tall condensed grotesque, all caps, tightly packed",
  handwritten: "a confident marker-pen handwritten script",
};

const STYLE_DIRECTIVE: Record<string, string> = {
  photoreal: "photorealistic, sharp studio lighting, shallow depth of field",
  "3d": "a glossy 3D render, soft global illumination, subtle rim light, Pixar-like finish",
  hypersaturated: "hyper-saturated colour, punchy contrast, hard key light, high-energy",
  minimal: "minimal editorial design, generous negative space, restrained palette",
  gaming: "dramatic gaming key art, neon rim lighting, dark moody background",
  documentary: "naturalistic documentary photography, muted grade, available light",
  cartoon: "flat vector cartoon illustration, bold outlines, simple shapes",
};

/** Headline words beyond this stop being readable at sidebar size. */
const MAX_TITLE_WORDS = 6;

export function trimTitle(title: string): string {
  const words = title.trim().split(/\s+/).filter(Boolean);
  return words.slice(0, MAX_TITLE_WORDS).join(" ");
}

function fontDirective(font: string): string {
  return FONT_DIRECTIVE[font] ?? `${font}, set heavy enough to read at a glance`;
}

function styleDirective(style: string): string {
  return STYLE_DIRECTIVE[style] ?? style;
}

/** Ordinals so a multi-person prompt can address each supplied photo unambiguously. */
const ORDINAL = ["first", "second", "third", "fourth", "fifth", "sixth"];

function personClause(person: PersonSpec, index: number, total: number, photoOrdinal: number | null): string {
  const bits: string[] = [];
  const who =
    total === 1
      ? "the person"
      : `person ${index + 1}`;

  if (photoOrdinal !== null) {
    bits.push(
      `The ${ORDINAL[photoOrdinal] ?? `#${photoOrdinal + 1}`} supplied person photo is ${who}: keep their facial identity clearly recognisable and unaltered, place them in ${REGION[normalisePosition(person.position)]}, ${GAZE[normalisePosition(person.position)]}, cropped from roughly mid-torso up and cleanly separated from the background.`,
    );
  } else {
    bits.push(`Place ${who} in ${REGION[normalisePosition(person.position)]}, ${GAZE[normalisePosition(person.position)]}.`);
  }
  if (person.expression && !/^keep/i.test(person.expression)) {
    bits.push(`Their expression should read as ${person.expression}, strongly enough to register at a glance.`);
  }
  if (person.clothing && !/^keep/i.test(person.clothing)) {
    bits.push(`Change their clothing to ${person.clothing}.`);
  }
  if (person.notes?.trim()) bits.push(person.notes.trim());
  return bits.join(" ");
}

/**
 * Concrete rendering instructions per treatment.
 *
 * Named concretely on purpose. "Emphasise this word" is ignored by gpt-image-2; "set this
 * word in white on a solid filled block" is not. Each entry takes the colour the user chose
 * (or falls back to the accent) so the instruction is always specific.
 */
function treatmentClause(e: TextEmphasis, accent: string): string {
  const colour = e.color?.trim() || accent;
  const word = `"${e.text.trim()}"`;
  switch (e.treatment) {
    case "highlight":
      return `Set ${word} in white on a solid ${colour} rectangular block that sits tight behind just those letters.`;
    case "color":
      return `Render ${word} in ${colour} while the rest of the line stays its base colour.`;
    case "glow":
      return `Give ${word} a bright ${colour} outer glow so it separates from everything behind it.`;
    case "outline":
      return `Give ${word} a thick ${colour} outline around the letterforms.`;
    case "underline":
      return `Underline ${word} with a heavy ${colour} stroke.`;
    case "circle":
      return `Draw a rough hand-drawn ${colour} circle around ${word}.`;
    case "marker":
      return `Scribble a ${colour} marker-pen swash behind ${word}, as if highlighted by hand.`;
    case "box":
      return `Enclose ${word} in a ${colour} outlined box.`;
    case "strikethrough":
      return `Strike a heavy ${colour} line through ${word}.`;
    case "gradient":
      return `Fill the letters of ${word} with a bold gradient running into ${colour}.`;
    case "shadow":
      return `Give ${word} a hard offset ${colour} drop shadow.`;
    case "arrow":
      return `Point a bold ${colour} arrow at ${word}.`;
    case "torn":
      return `Place ${word} on a torn paper strip in ${colour}.`;
    case "tape":
      return `Place ${word} on a strip of ${colour} tape, slightly angled.`;
    default:
      // A treatment the user typed themselves — pass it through rather than drop it.
      return `Apply this to ${word}: ${e.treatment}.`;
  }
}

const EFFECT_CLAUSE: Record<string, string> = {
  none: "",
  outline: "with a thick contrasting outline around every letter",
  shadow: "with a hard offset drop shadow",
  glow: "with a soft outer glow",
  "3d": "extruded into chunky 3D letters with visible depth",
  chrome: "in polished chrome with sharp specular highlights",
  sticker: "as a die-cut sticker with a thick white border and a subtle shadow",
  neon: "as glowing neon tubing against the darker background",
  gradient: "filled with a bold two-stop gradient",
};

const CASE_CLAUSE: Record<string, string> = {
  upper: "Set it in ALL CAPS.",
  title: "Set it in Title Case.",
  sentence: "Set it in sentence case.",
  lower: "Set it in lowercase.",
};

function colourClause(colors: string[]): string {
  const list = colors.filter(Boolean).slice(0, 4);
  if (!list.length) return "";
  if (list.length === 1) return `Use ${list[0]} as the dominant accent colour throughout.`;
  return `Build the palette from these exact colours: ${list.join(", ")}. Use the first as the dominant accent.`;
}

/**
 * Assemble the prompt.
 *
 * `hasSubjectPhoto` and `hasTemplate` matter because the reference images arrive
 * separately in the multipart request and the prompt must tell the model what each one is
 * for — otherwise it blends them.
 */
export function buildThumbPrompt(
  spec: ThumbSpec,
  opts: {
    hasTemplate?: boolean;
    /**
     * For each person, the index of their photo among the attached person references, or
     * undefined when no usable photo was attached. Derived from what actually loaded, never
     * from what was requested — see lib/thumbs/generate.ts.
     */
    photoOrdinals?: (number | undefined)[];
    screenshotCount?: number;
    variantHint?: string;
    /** Free-text from the Customise panel, applied to one variant. */
    extraDirection?: string;
  } = {},
): string {
  const parts: string[] = [];
  const title = trimTitle(spec.title);

  const ratio = spec.aspectRatio || "16:9";
  const shape =
    ratio === "9:16" ? "vertical" : ratio === "1:1" ? "square" : ratio === "4:5" ? "portrait" : "landscape";
  parts.push(
    `Design a YouTube thumbnail, ${ratio} ${shape}, built to stay readable when shown as small as 120 pixels wide.`,
  );

  const match = spec.matchTemplate ?? {
    headline: false, background: false, colors: false, layout: false, people: false,
  };

  if (opts.hasTemplate) {
    // Assembled from the match flags rather than fixed, because the blanket "do not copy
    // its subject matter" flatly contradicts "reproduce its background" once that is
    // switched on — and a prompt that argues with itself gets resolved arbitrarily.
    const copy: string[] = ["its composition language", "its colour energy", "its typographic weight"];
    const avoid: string[] = ["any player interface baked into it such as timestamps or progress bars"];

    if (match.headline) copy.push("the exact typographic treatment of its headline — weight, case, colour, outline and shadow");
    if (match.background) copy.push("its background scene and treatment, reproduced closely");
    if (match.colors) copy.push("its exact colour palette");
    if (match.layout) copy.push("its layout: the same arrangement of subject, text and empty space");
    if (match.people) copy.push("the way its people are posed, cropped and lit");

    // Text and identity are never copied. Reproducing another creator's words or face is
    // not a style choice, so these stay on the avoid list whatever the flags say.
    avoid.push("its wording");
    if (!match.people) avoid.push("its people");
    else avoid.push("the identity of its people — use only the supplied person photos");
    if (!match.background) avoid.push("its subject matter");

    parts.push(
      `The FIRST reference image is a style reference. Copy ${copy.join(", ")}. Do NOT copy ${avoid.join(", ")}.`,
    );
  }

  // People. `photoOrdinals` says which of them actually had a photo attached, in the same
  // order the references were sent, so each clause points at the right image.
  const persons = spec.persons ?? [];
  if (persons.length > 1) {
    parts.push(`There are ${persons.length} people in this thumbnail. Keep them visually distinct and do not merge or duplicate them.`);
  }
  persons.forEach((person, i) => {
    const ordinal = opts.photoOrdinals?.[i];
    parts.push(personClause(person, i, persons.length, ordinal === undefined ? null : ordinal));
  });

  // Background — skipped entirely when the template supplies it, since an authored scene
  // and a copied one cannot both be the background.
  if (match.background && opts.hasTemplate) {
    parts.push("Use the reference image's background, reproduced closely.");
  } else if (spec.background.prompt.trim()) {
    parts.push(`Background: ${spec.background.prompt.trim()}. Keep it simple enough that the subject and headline stay dominant.`);
  }

  // Screenshots / extra imagery
  if (opts.screenshotCount) {
    parts.push(
      `${opts.screenshotCount === 1 ? "An additional supplied image" : `${opts.screenshotCount} additional supplied images`} should be composited into ${REGION[normalisePosition(spec.extras.screenshotPosition)]}, shown straight-on and unobstructed, as ${opts.screenshotCount === 1 ? "a clean inset panel" : "clean inset panels"}.`,
    );
  }

  // Headline — quoted exactly once, with an explicit ban on invented text
  const ts = spec.textStyle;
  const subtitle = (ts.subtitle ?? "").trim();
  const accent = (ts.colors ?? []).filter(Boolean)[0] || "a high-contrast accent colour";

  if (title) {
    // The full set of words allowed anywhere, so the ban stays accurate once a subtitle
    // exists — otherwise "no other words" contradicts the subtitle we just asked for.
    const allowed = subtitle ? `"${title}" and "${subtitle}"` : `"${title}"`;
    parts.push(
      `Render this text EXACTLY, spelled exactly as written, and place no other words anywhere in the image: ${allowed}.`,
    );

    if (match.headline && opts.hasTemplate) {
      // Their treatment, our words — so the authored font/effect/case are deliberately not
      // emitted here; sending both would give the model two conflicting briefs.
      parts.push(
        `Set the headline "${title}" using the reference image's exact headline treatment — same typeface weight, letter case, colour, outline and shadow — placed as the reference places it.`,
      );
    } else {
      const effect = EFFECT_CLAUSE[ts.effect] ?? (ts.effect && ts.effect !== "none" ? ts.effect : "");
      parts.push(
        `Set the headline "${title}" in ${fontDirective(ts.font)}, occupying ${REGION[normalisePosition(ts.position)]}, at a size that fills most of that region${effect ? `, ${effect}` : ", with a thick contrasting outline"}.`,
      );
      if (CASE_CLAUSE[ts.textCase]) parts.push(CASE_CLAUSE[ts.textCase]);
    }

    if (subtitle) {
      const subEffect = EFFECT_CLAUSE[ts.subtitleEffect] ?? "";
      parts.push(
        `Directly beneath it, set the smaller secondary line "${subtitle}" in ${fontDirective(ts.subtitleFont || "condensed")}, at roughly a third the headline's height and clearly subordinate to it${subEffect ? `, ${subEffect}` : ""}.`,
      );
    }

    // Per-word treatments last within the text block, so they override the line-level look.
    for (const e of ts.emphasis ?? []) {
      if (!e.text?.trim()) continue;
      const inLine = e.target === "subtitle" ? subtitle : title;
      if (!inLine.toLowerCase().includes(e.text.trim().toLowerCase())) continue;
      parts.push(treatmentClause(e, accent));
    }
  } else {
    parts.push("Do not place any text in the image.");
  }

  // Skipped when the palette is being taken from the template: the reference clause above
  // already says "its exact colour palette", and adding an authored list here would hand
  // the model two different palettes and let it pick.
  if (!(match.colors && opts.hasTemplate)) {
    const colours = colourClause(spec.textStyle.colors);
    if (colours) parts.push(colours);
  }

  // Accessories
  const accessories = spec.extras.accessories.filter(Boolean);
  if (accessories.length) {
    parts.push(`Add these graphic elements, arranged so they never cover the face or the headline: ${accessories.join(", ")}.`);
  }

  // Style
  parts.push(`Overall style: ${styleDirective(spec.extras.stylePreset)}.`);

  // Safe areas, phrased as a margin.
  //
  // Deliberately does NOT name the duration badge or the progress bar. Naming them made
  // gpt-image-2 DRAW them — generated thumbnails came back with a fake "11:45" timestamp
  // and a red bar baked into the picture. YouTube overlays the real ones at play time, so
  // a drawn copy is both wrong and doubled. Describe the empty space, then forbid the
  // furniture explicitly.
  parts.push(
    "Leave the bottom edge and the bottom-right corner visually clear and uncluttered: keep all faces, text and key detail inside the central 90% of the frame.",
  );
  parts.push(
    "Do NOT draw any video-player interface: no timestamp, no duration badge, no progress or scrub bar, no play button, no like/view counters, no browser or app chrome of any kind.",
  );
  parts.push("High contrast, clear silhouettes, no small print, no watermarks, no logos other than those supplied.");

  if (opts.variantHint) parts.push(opts.variantHint);
  // Last, so it can override anything above it — this is the user talking directly to the
  // model about one specific image.
  if (opts.extraDirection?.trim()) parts.push(opts.extraDirection.trim());

  return parts.join(" ");
}

/**
 * Three genuinely different takes rather than three samples of one prompt.
 *
 * Asking gpt-image-2 for n=3 gives near-duplicates, which is useless for choosing. Each
 * variant gets a distinct compositional instruction instead, so the set is worth picking from.
 */
export const VARIANT_HINTS = [
  "Composition A: subject large and close, headline tight against them, minimal background detail.",
  "Composition B: pull back a little, give the background more room to tell the story, headline stacked in two lines.",
  "Composition C: strongest contrast of the three — bolder colour blocking behind the headline and a more dramatic light on the subject.",
  "Composition D: asymmetric layout, headline offset and overlapping the subject slightly.",
  "Composition E: cleanest, most editorial treatment of the three, with the most negative space.",
];
